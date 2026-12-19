import { ComponentControllerElement, ComponentDialogElement, ComponentPayload } from './renderer-types'
import { PanelRenderer } from './renderer'
import {
  clickFocusedElement,
  componentDialogTitle,
  createSwitchVisual,
  entityStateOrUnknown,
  mixHexColor,
} from './renderer-primitives'
import {
  LIGHT_DETAIL_PRESET_DEFINITIONS,
  LIGHT_PRESET_MAXIMUM_HOLD_MS,
  LIGHT_PRESET_MINIMUM_HOLD_MS,
  LIGHT_PRESET_STABLE_CONFIRMATION_MS,
  UNSUPPORTED_LIGHT_VISUAL_BRIGHTNESS_PERCENT,
  UNSUPPORTED_LIGHT_VISUAL_TEMPERATURE_KELVIN,
  climateControlStructureKey,
  climateEffectMode as climateEffectModeImpl,
  climateIsPoweredOn,
  climateIsRunning,
  climateModeIcon,
  climateModeLabel,
  climateOperationModeValues,
  climateOptionPresentation,
  climatePowerCommand,
  climatePresentationMode,
  climateSwingModeLabel,
  hsToRgbColor,
  lightColorHs as lightColorHsImpl,
  lightColorPickerHsFromPoint,
  lightColorPickerPointFromHs,
  lightColorRgb as lightColorRgbImpl,
  lightColorServiceData,
  lightControlMode,
  lightControlModes as lightControlModesImpl,
  lightPresetBrightnessServiceData,
  lightPresetPendingDecision,
  lightRealtimeCapabilities,
  lightSupportsColor,
  lightVisualValueForCapability,
  normalizeClimateCapabilities,
  reconcileClimateTargetTemperature,
  relativeLightColorTemperature,
  resolveClimateDeviceType,
} from '@/studio/shared/device'
import { applyRangeProgressCss, syncHtmlRangeProgress } from '../shared/util/range-progress'
import { positionScaledPopupMenu } from '../shared/util/editor-floating-layout'
import { domElement, uiButton } from '@/studio/shared/util/dom'
import { createUiIcon, createUiIconSlot } from '../shared/ui'
import { randomUUID } from '@/kernel/core/random-uuid'
import { motionPosition, railCorrection } from '@/studio/runtime/core/reported-motion'
import {
  airerDevicePosition as airerDevicePositionImpl,
  airerPresentationPositionForState,
  airerReportedPosition,
  coverPendingDisplayPosition,
  coverPositionReachedTarget,
  coverSupportsService,
  coverTiltEndpoints,
  coverTiltLegend,
  dreamCurtainIsRetracted,
  hasNativeCoverTilt,
  reportedCoverPosition,
  reportedCoverState,
  learnAirerPositionCalibration,
  physicalCoverState,
  relatedWaterHeaterEntities,
  waterHeaterRelatedEntityLabel,
} from './controls/cover-runtime'
import { bindRuntimeDialogEscape, showRuntimeDialog } from './popups'
import { weatherSceneStyle } from './weather-forecast'
import { cameraPopupLayout as cameraPopupLayoutImpl, cameraPreviewRatio, popupPlacement } from '../bridge/presets'
import { attachPopupLayoutDrag, type PopupLayoutDragMetrics } from './popup-drag'
import { mountCameraMedia } from '@/studio/panel-renderer/registry/camera-media'
import { mountCameraPages } from '@/studio/platform/camera/camera-pages'
import { createCameraAudio, mountCameraAudioButton } from '@/studio/shared/camera'
import type { CameraAudioHandle } from '@/studio/shared/camera'
import {
  relatedEntityLabel,
  relatedEntityNeedsConfirmation,
  relatedEntityOptions as relatedEntityOptionsImpl,
  relatedEntitySelectService,
  relatedPopupContext,
  selectedRelatedEntities as selectedRelatedEntitiesImpl,
} from '../shared/related-entities'
import { shellConfirm } from '@/studio/platform/shell-chrome'
import { dreamBladesAllowed } from '@/studio/runtime/cover/dream-blades'
import { createCoverPositionRow, createNativeCoverTiltControls } from '@/studio/runtime/cover/cover-position-controls'

export function createCapabilityDetailsControls(
  this: PanelRenderer,
  capabilityEntityId: any,
  externalStateSnapshot: any,
  {
    interactive: isControlsInteractive = true,
    variant: capabilityVariant = '',
    selectLabel: selectLabel = '模式',
  } = {},
): ComponentControllerElement {
  const capabilityControlsSection: ComponentControllerElement = document.createElement('section')
  ;(capabilityControlsSection.className =
    'hb-capability-details-controls' +
    (capabilityVariant ? ' hb-capability-details-controls--' + capabilityVariant : '')),
    (capabilityControlsSection.inert = !isControlsInteractive)
  const capabilityDomain = String(capabilityEntityId || '').split('.', 1)[0]
  let capabilityEntityState = externalStateSnapshot || entityStateOrUnknown(this.states, capabilityEntityId)
  let isPowerPending = false,
    isModePending = false,
    isPresetSpeedPending = false,
    isFanSpeedRangePending = false,
    isNumericRangePending = false
  const componentDeviceType =
      capabilityDomain === 'fan'
        ? resolveClimateDeviceType(
            {
              properties: {} as Record<string, any>,
            },
            capabilityEntityState,
            capabilityEntityId,
          )
        : 'generic',
    modeLabelOverrides = {
      entityId: capabilityEntityId,
      entityMetadata: this.entityMetadata,
      entityTranslations: this.entityTranslations,
    },
    getEntityAttributes = () => capabilityEntityState?.attributes || {},
    isCapabilityUnavailable = () =>
      ['unknown', 'unavailable'].includes(String(capabilityEntityState?.state || '').toLowerCase()),
    controlDescriptors: any = [],
    isPowerToggleCapable = ['fan', 'switch', 'input_boolean'].includes(capabilityDomain),
    switchVisual = createSwitchVisual({
      label: '电源',
      interactive: isControlsInteractive,
      compact: capabilityVariant === 'air-purifier',
      onToggle: async () => {
        if (!isControlsInteractive || isPowerPending || isCapabilityUnavailable()) return
        const isTurnedOff = String(capabilityEntityState?.state || '').toLowerCase() === 'off',
          previousState = capabilityEntityState
        isPowerPending = true
        capabilityEntityState = {
          ...capabilityEntityState,
          state: isTurnedOff ? 'on' : 'off',
        }
        syncEntityState(capabilityEntityState)
        try {
          await this.callEntityService(
            capabilityDomain === 'fan' ? 'fan' : 'homeassistant',
            capabilityDomain === 'fan' ? (isTurnedOff ? 'turn_on' : 'turn_off') : 'toggle',
            capabilityEntityId,
          )
        } catch (powerToggleError: any) {
          capabilityEntityState = previousState
          this.options.onError?.(powerToggleError)
        } finally {
          isPowerPending = false
          syncEntityState(capabilityEntityState)
        }
      },
    })
  switchVisual.visual.classList.add('hb-capability-power'),
    isPowerToggleCapable && capabilityControlsSection.append(switchVisual.visual)
  const createSelectControl = (
      optionControlLabel: any,
      optionCandidates: any,
      activeOptionValue: any,
      optionServiceName: any,
      servicePayloadKey: any,
      optionServiceDomain = capabilityDomain,
    ) => {
      const selectOptions = [
        ...new Set<string>(
          (optionCandidates || []).map((optionText: any) => String(optionText ?? '').trim()).filter(Boolean),
        ),
      ]
      if (
        !selectOptions.length &&
        !(['electric-bed', 'electric-bed-memory'].includes(capabilityVariant) && capabilityDomain === 'select')
      )
        return
      const optionGroupSection = domElement(document, 'section', 'hb-capability-option-group')
      const optionGroupTitle = domElement(document, 'strong', null, optionControlLabel)
      const optionGroupBox = document.createElement('div')
      if (
        ((optionGroupBox.className = 'hb-capability-options'),
        ['electric-bed', 'electric-bed-memory'].includes(capabilityVariant) && capabilityDomain === 'select')
      ) {
        const bedSelectWrapper = domElement(document, 'div', 'hb-electric-bed-select')
        const bedSelectTriggerButton = uiButton(document, {
          className: 'hb-electric-bed-select-trigger',
          ariaLabel: optionControlLabel,
        })
        bedSelectTriggerButton.setAttribute('aria-haspopup', 'listbox'),
          bedSelectTriggerButton.setAttribute('aria-expanded', 'false')
        const bedSelectValueLabel = document.createElement('span'),
          bedSelectArrowIcon = document.createElement('i')
        bedSelectArrowIcon.setAttribute('aria-hidden', 'true'),
          bedSelectTriggerButton.append(bedSelectValueLabel, bedSelectArrowIcon)
        const bedSelectMenu = document.createElement('div')
        ;(bedSelectMenu.className = 'hb-electric-bed-select-menu'),
          (bedSelectMenu.id =
            'hb-bed-select-' +
            String(this.renderNamespace || 'runtime').replace(/[^a-z0-9_-]/gi, '-') +
            '-' +
            capabilityEntityId.replace(/[^a-z0-9_-]/gi, '-')),
          bedSelectMenu.setAttribute('role', 'listbox'),
          bedSelectMenu.setAttribute('popover', 'auto'),
          (bedSelectMenu.hidden = true),
          bedSelectTriggerButton.setAttribute('aria-controls', bedSelectMenu.id)
        let isSelectPending = false
        const isBedSelectMenuOpen = () => {
            try {
              return bedSelectMenu.matches(':popover-open')
            } catch {
              return bedSelectMenu.dataset.open === 'true'
            }
          },
          syncSelectState = () => {
            if (!isBedSelectMenuOpen() && bedSelectMenu.hidden) return
            // 与气候下拉同一套缩放定位：0.6 倍弹窗里菜单保持视觉宽度并夹在可视区。
            positionScaledPopupMenu(bedSelectTriggerButton, bedSelectMenu, {
              minWidth: 150,
              maxHeight: 306,
              margin: 10,
              gap: 5,
            })
          },
          closeBedSelectMenu = () => {
            isBedSelectMenuOpen() && typeof bedSelectMenu.hidePopover == 'function' && bedSelectMenu.hidePopover(),
              (bedSelectMenu.hidden = true),
              (bedSelectMenu.dataset.open = 'false'),
              bedSelectTriggerButton.setAttribute('aria-expanded', 'false')
          },
          openBedSelectMenu = (shouldRestoreFocus = false) => {
            bedSelectTriggerButton.disabled ||
              ((bedSelectMenu.hidden = false),
              typeof bedSelectMenu.showPopover == 'function'
                ? bedSelectMenu.showPopover()
                : (bedSelectMenu.dataset.open = 'true'),
              bedSelectTriggerButton.setAttribute('aria-expanded', 'true'),
              syncSelectState(),
              shouldRestoreFocus &&
                (
                  bedSelectMenu.querySelector<HTMLElement>('[aria-selected="true"]') ||
                  bedSelectMenu.querySelector<HTMLElement>('[role="option"]')
                )?.focus())
          },
          selectBedValue = async (bedSelectedValue: any) => {
            if (!isControlsInteractive || isSelectPending || !bedSelectedValue || isCapabilityUnavailable()) return
            const previousStateOnSelect = capabilityEntityState
            ;(isSelectPending = true),
              closeBedSelectMenu(),
              (capabilityEntityState = {
                ...capabilityEntityState,
                state: optionServiceName === 'select_option' ? bedSelectedValue : capabilityEntityState.state,
                attributes: {
                  ...getEntityAttributes(),
                  [servicePayloadKey]: bedSelectedValue,
                },
              }),
              syncEntityState(capabilityEntityState)
            try {
              await this.callEntityService(optionServiceDomain, optionServiceName, capabilityEntityId, {
                [servicePayloadKey]: bedSelectedValue,
              })
            } catch (selectError: any) {
              ;(capabilityEntityState = previousStateOnSelect),
                syncEntityState(previousStateOnSelect),
                this.options.onError?.(selectError)
            } finally {
              ;(isSelectPending = false), syncEntityState(capabilityEntityState)
            }
          },
          renderSelectOptions = (valuesList: any, bedCurrentOptionValue: any) => {
            bedSelectMenu.replaceChildren(
              ...valuesList.map((selectableValue: any) => {
                const bedSelectOptionButton = document.createElement('button')
                ;(bedSelectOptionButton.type = 'button'),
                  (bedSelectOptionButton.className = 'hb-electric-bed-select-option'),
                  bedSelectOptionButton.setAttribute('role', 'option'),
                  (bedSelectOptionButton.dataset.value = selectableValue),
                  (bedSelectOptionButton.textContent = selectableValue)
                const isSelectedOption = selectableValue === String(bedCurrentOptionValue ?? '')
                return (
                  bedSelectOptionButton.classList.toggle('active', isSelectedOption),
                  bedSelectOptionButton.setAttribute('aria-selected', String(isSelectedOption)),
                  bedSelectOptionButton.addEventListener('click', () => selectBedValue(selectableValue)),
                  bedSelectOptionButton
                )
              }),
            )
            const selectedOptionLabel = valuesList.includes(String(bedCurrentOptionValue ?? ''))
              ? String(bedCurrentOptionValue)
              : valuesList[0] || '读取中…'
            ;(bedSelectValueLabel.textContent = selectedOptionLabel), (bedSelectValueLabel.title = selectedOptionLabel)
          }
        bedSelectTriggerButton.addEventListener('click', () => {
          isBedSelectMenuOpen() || bedSelectMenu.dataset.open === 'true' ? closeBedSelectMenu() : openBedSelectMenu()
        }),
          bedSelectTriggerButton.addEventListener('keydown', (bedTriggerKeyEvent) => {
            ;['ArrowDown', 'ArrowUp', 'Enter', ' '].includes(bedTriggerKeyEvent.key) &&
              (bedTriggerKeyEvent.preventDefault(), openBedSelectMenu(true))
          }),
          bedSelectMenu.addEventListener('keydown', (bedMenuKeyEvent) => {
            const selectOptionButtons = [...bedSelectMenu.querySelectorAll<HTMLElement>('[role="option"]')],
              indexOf = selectOptionButtons.findIndex(
                (selectOptionButton) => selectOptionButton === document.activeElement,
              )
            if (bedMenuKeyEvent.key === 'Escape')
              bedMenuKeyEvent.preventDefault(),
                bedMenuKeyEvent.stopPropagation(),
                closeBedSelectMenu(),
                bedSelectTriggerButton.focus()
            else {
              if (bedMenuKeyEvent.key === 'ArrowDown' || bedMenuKeyEvent.key === 'ArrowUp') {
                bedMenuKeyEvent.preventDefault()
                const navigationStep = bedMenuKeyEvent.key === 'ArrowDown' ? 1 : -1
                selectOptionButtons[
                  (indexOf + navigationStep + selectOptionButtons.length) % selectOptionButtons.length
                ]?.focus()
              } else
                (bedMenuKeyEvent.key === 'Enter' || bedMenuKeyEvent.key === ' ') &&
                  (bedMenuKeyEvent.preventDefault(), clickFocusedElement())
            }
          }),
          bedSelectMenu.addEventListener('toggle', (menuToggleEvent) => {
            const isBedMenuOpen = menuToggleEvent.newState === 'open'
            ;(bedSelectMenu.hidden = !isBedMenuOpen),
              (bedSelectMenu.dataset.open = String(isBedMenuOpen)),
              bedSelectTriggerButton.setAttribute('aria-expanded', String(isBedMenuOpen)),
              isBedMenuOpen && syncSelectState()
          }),
          bedSelectWrapper.append(bedSelectTriggerButton, bedSelectMenu),
          optionGroupSection.append(optionGroupTitle, bedSelectWrapper),
          capabilityControlsSection.append(optionGroupSection),
          controlDescriptors.push({
            type: 'bed-select',
            service: optionServiceName,
            dataKey: servicePayloadKey,
            trigger: bedSelectTriggerButton,
            menu: bedSelectMenu,
            renderOptions: renderSelectOptions,
            closeMenu: closeBedSelectMenu,
            isPending: () => isSelectPending,
          })
        return
      }
      const modeButtons: any = []
      for (const capabilityModeValue of selectOptions) {
        const modeButton = document.createElement('button')
        modeButton.type = 'button'
        const modeLabelMap = {
          auto: '自动',
          sleep: '睡眠',
          favorite: '喜爱',
          none: '标准',
          manual: '手动',
          silent: '静音',
        }
        ;(modeButton.textContent =
          capabilityVariant === 'air-purifier' && optionControlLabel === '运行模式'
            ? (modeLabelMap as any)[capabilityModeValue.toLowerCase()] || capabilityModeValue
            : capabilityDomain === 'fan' && componentDeviceType === 'bath-heater' && optionControlLabel === '运行模式'
              ? climateModeLabel(capabilityModeValue, 'bath-heater', modeLabelOverrides)
              : capabilityModeValue),
          (modeButton.dataset.value = capabilityModeValue),
          modeButton.classList.toggle('active', capabilityModeValue === String(activeOptionValue ?? '')),
          modeButton.addEventListener('click', async () => {
            if (!isControlsInteractive || isModePending) return
            isModePending = true
            modeButtons.forEach((disabledModeButton: any) => {
              disabledModeButton.disabled = true
            })
            const previousStateOnMode = capabilityEntityState
            ;(capabilityEntityState = {
              ...capabilityEntityState,
              state: optionServiceName === 'select_option' ? capabilityModeValue : capabilityEntityState.state,
              attributes: {
                ...getEntityAttributes(),
                [servicePayloadKey]: capabilityModeValue,
              },
            }),
              syncEntityState(capabilityEntityState)
            try {
              await this.callEntityService(optionServiceDomain, optionServiceName, capabilityEntityId, {
                [servicePayloadKey]: capabilityModeValue,
              })
            } catch (modeError: any) {
              ;(capabilityEntityState = previousStateOnMode),
                syncEntityState(previousStateOnMode),
                this.options.onError?.(modeError)
            } finally {
              isModePending = false
              modeButtons.forEach((enabledModeButton: any) => {
                enabledModeButton.disabled = false
              })
              syncEntityState(capabilityEntityState)
            }
          }),
          modeButtons.push(modeButton),
          optionGroupBox.append(modeButton)
      }
      optionGroupSection.append(optionGroupTitle, optionGroupBox),
        capabilityControlsSection.append(optionGroupSection),
        controlDescriptors.push({
          type: 'options',
          service: optionServiceName,
          dataKey: servicePayloadKey,
          buttons: modeButtons,
        })
    },
    fanSpeedPercentage = Number(getEntityAttributes().percentage)
  if (capabilityDomain === 'fan' && Number.isFinite(fanSpeedPercentage)) {
    if (capabilityVariant === 'air-purifier') {
      const speedGroupSection = document.createElement('section')
      speedGroupSection.className = 'hb-capability-option-group hb-air-purifier-speed-group'
      const speedGroupTitle = domElement(document, 'strong', null, '风速')
      const speedGroupBox = domElement(document, 'div', 'hb-capability-options hb-air-purifier-speed-options')
      const speedPresets = [
        {
          label: '低',
          value: 33,
        },
        {
          label: '中',
          value: 66,
        },
        {
          label: '高',
          value: 100,
        },
      ].map((speedEntry) => {
        const speedPresetButton = document.createElement('button')
        return (
          (speedPresetButton.type = 'button'),
          (speedPresetButton.textContent = speedEntry.label),
          (speedPresetButton.dataset.percentage = String(speedEntry.value)),
          speedPresetButton.addEventListener('click', async () => {
            if (!isControlsInteractive || isPresetSpeedPending || isCapabilityUnavailable()) return
            isPresetSpeedPending = true
            speedPresets.forEach((disabledSpeedButton) => {
              disabledSpeedButton.disabled = true
            })
            const previousStateOnSpeed = capabilityEntityState
            capabilityEntityState = {
              ...capabilityEntityState,
              attributes: {
                ...getEntityAttributes(),
                percentage: speedEntry.value,
              },
            }
            syncEntityState(capabilityEntityState)
            try {
              await this.callEntityService('fan', 'set_percentage', capabilityEntityId, {
                percentage: speedEntry.value,
              })
            } catch (speedError: any) {
              capabilityEntityState = previousStateOnSpeed
              this.options.onError?.(speedError)
            } finally {
              isPresetSpeedPending = false
              syncEntityState(capabilityEntityState)
              speedPresets.forEach((enabledSpeedButton) => {
                enabledSpeedButton.disabled = false
              })
            }
          }),
          speedGroupBox.append(speedPresetButton),
          speedPresetButton
        )
      })
      speedGroupSection.append(speedGroupTitle, speedGroupBox),
        capabilityControlsSection.append(speedGroupSection),
        controlDescriptors.push({
          type: 'percentage-options',
          buttons: speedPresets,
        })
    } else {
      const fanSpeedRangeSection = domElement(document, 'section', 'hb-capability-range-group')
      const fanSpeedRangeHeading = domElement(document, 'div', 'hb-capability-range-heading')
      const fanSpeedRangeTitle = domElement(document, 'strong', null, '风速')
      const fanSpeedRangeOutputElement = document.createElement('output')
      fanSpeedRangeHeading.append(fanSpeedRangeTitle, fanSpeedRangeOutputElement)
      const fanSpeedRangeSlider = document.createElement('input')
      ;(fanSpeedRangeSlider.type = 'range'),
        /* 统一滑条观感由 main.css 的 `hos-range-ui` 提供（胶囊轨道 + 16px 圆点）。 */
        fanSpeedRangeSlider.classList.add('hos-range-ui'),
        (fanSpeedRangeSlider.min = '0'),
        (fanSpeedRangeSlider.max = '100'),
        (fanSpeedRangeSlider.step = '1'),
        (fanSpeedRangeSlider.value = String(fanSpeedPercentage)),
        syncHtmlRangeProgress(fanSpeedRangeSlider),
        fanSpeedRangeSlider.addEventListener('input', () => syncHtmlRangeProgress(fanSpeedRangeSlider)),
        fanSpeedRangeSlider.addEventListener('change', async () => {
          if (!isControlsInteractive || isFanSpeedRangePending || isCapabilityUnavailable()) return
          isFanSpeedRangePending = true
          fanSpeedRangeSlider.disabled = true
          capabilityControlsSection.setAttribute('aria-busy', 'true')
          const previousStateOnFanSpeed = capabilityEntityState,
            fanSpeedValue = Number(fanSpeedRangeSlider.value)
          capabilityEntityState = {
            ...capabilityEntityState,
            attributes: {
              ...getEntityAttributes(),
              percentage: fanSpeedValue,
            },
          }
          syncEntityState(capabilityEntityState)
          try {
            await this.callEntityService('fan', 'set_percentage', capabilityEntityId, {
              percentage: fanSpeedValue,
            })
          } catch (fanSpeedError: any) {
            capabilityEntityState = previousStateOnFanSpeed
            this.options.onError?.(fanSpeedError)
          } finally {
            isFanSpeedRangePending = false
            fanSpeedRangeSlider.disabled = false
            capabilityControlsSection.removeAttribute('aria-busy')
            syncEntityState(capabilityEntityState)
          }
        }),
        fanSpeedRangeSection.append(fanSpeedRangeHeading, fanSpeedRangeSlider),
        capabilityControlsSection.append(fanSpeedRangeSection),
        controlDescriptors.push({
          type: 'range',
          input: fanSpeedRangeSlider,
          output: fanSpeedRangeOutputElement,
          dataKey: 'percentage',
        })
    }
  }
  if (
    (capabilityDomain === 'fan' &&
      createSelectControl(
        '运行模式',
        getEntityAttributes().preset_modes,
        getEntityAttributes().preset_mode,
        'set_preset_mode',
        'preset_mode',
      ),
    capabilityDomain === 'select' &&
      createSelectControl(
        selectLabel,
        getEntityAttributes().options,
        capabilityEntityState?.state,
        'select_option',
        'option',
        'select',
      ),
    ['number', 'input_number'].includes(capabilityDomain))
  ) {
    const rangeMinimum = Number.isFinite(Number(getEntityAttributes().min)) ? Number(getEntityAttributes().min) : 0,
      rangeMaximum = Number.isFinite(Number(getEntityAttributes().max)) ? Number(getEntityAttributes().max) : 100,
      rangeStep =
        Number.isFinite(Number(getEntityAttributes().step)) && Number(getEntityAttributes().step) > 0
          ? Number(getEntityAttributes().step)
          : 1,
      numericRangeSection = document.createElement('section')
    numericRangeSection.className = 'hb-capability-range-group'
    const numericRangeHeading = domElement(document, 'div', 'hb-capability-range-heading')
    const numericRangeTitle = domElement(document, 'strong', null, getEntityAttributes().unit_of_measurement)
      ? '数值（' + getEntityAttributes().unit_of_measurement + '）'
      : '数值'
    const numericRangeOutputElement = document.createElement('output')
    numericRangeHeading.append(numericRangeTitle, numericRangeOutputElement)
    const numericRangeSlider = document.createElement('input')
    ;(numericRangeSlider.type = 'range'),
      /* 统一滑条观感由 main.css 的 `hos-range-ui` 提供（胶囊轨道 + 16px 圆点）。 */
      numericRangeSlider.classList.add('hos-range-ui'),
      (numericRangeSlider.min = String(rangeMinimum)),
      (numericRangeSlider.max = String(rangeMaximum)),
      (numericRangeSlider.step = String(rangeStep)),
      (numericRangeSlider.value = String(Number(capabilityEntityState?.state) || rangeMinimum)),
      syncHtmlRangeProgress(numericRangeSlider),
      numericRangeSlider.addEventListener('input', () => syncHtmlRangeProgress(numericRangeSlider)),
      numericRangeSlider.addEventListener('change', async () => {
        if (!isControlsInteractive || isNumericRangePending || isCapabilityUnavailable()) return
        isNumericRangePending = true
        numericRangeSlider.disabled = true
        capabilityControlsSection.setAttribute('aria-busy', 'true')
        const previousStateOnRange = capabilityEntityState,
          rangeValue = Number(numericRangeSlider.value)
        capabilityEntityState = {
          ...capabilityEntityState,
          state: String(rangeValue),
        }
        syncEntityState(capabilityEntityState)
        try {
          await this.callEntityService(capabilityDomain, 'set_value', capabilityEntityId, {
            value: rangeValue,
          })
        } catch (rangeError: any) {
          capabilityEntityState = previousStateOnRange
          this.options.onError?.(rangeError)
        } finally {
          isNumericRangePending = false
          numericRangeSlider.disabled = false
          capabilityControlsSection.removeAttribute('aria-busy')
          syncEntityState(capabilityEntityState)
        }
      }),
      numericRangeSection.append(numericRangeHeading, numericRangeSlider),
      capabilityControlsSection.append(numericRangeSection),
      controlDescriptors.push({
        type: 'range',
        input: numericRangeSlider,
        output: numericRangeOutputElement,
        dataKey: 'state',
      })
  }
  function syncEntityState(nextState: any) {
    capabilityEntityState = nextState || capabilityEntityState
    const lowerCase = String(capabilityEntityState?.state || '').toLowerCase(),
      hasCustomVisualState =
        capabilityDomain === 'fan' ? !['off', 'unknown', 'unavailable'].includes(lowerCase) : lowerCase === 'on',
      isPowerVisualActive = capabilityVariant !== 'air-purifier' || hasCustomVisualState
    isPowerToggleCapable &&
      switchVisual.sync(hasCustomVisualState, {
        unavailable: isCapabilityUnavailable(),
        pending: isPowerPending,
      })
    capabilityControlsSection.classList.toggle(
      'is-command-pending',
      isPowerPending || isModePending || isPresetSpeedPending || isFanSpeedRangePending || isNumericRangePending,
    )
    for (const controlDescriptor of controlDescriptors)
      if (controlDescriptor.type === 'options') {
        const descriptorStateValue =
          controlDescriptor.service === 'select_option'
            ? capabilityEntityState?.state
            : getEntityAttributes()[controlDescriptor.dataKey]
        controlDescriptor.buttons.forEach((descriptorButton: any) =>
          descriptorButton.classList.toggle(
            'active',
            isPowerVisualActive && descriptorButton.dataset.value === String(descriptorStateValue ?? ''),
          ),
        )
      } else {
        if (controlDescriptor.type === 'bed-select') {
          const descriptorOptionValues = [
              ...new Set(
                (getEntityAttributes().options || [])
                  .map((rawInputValue: any) => String(rawInputValue ?? '').trim())
                  .filter(Boolean),
              ),
            ],
            descriptorCurrentValue =
              controlDescriptor.service === 'select_option'
                ? capabilityEntityState?.state
                : getEntityAttributes()[controlDescriptor.dataKey]
          controlDescriptor.renderOptions(descriptorOptionValues, descriptorCurrentValue),
            (controlDescriptor.trigger.disabled =
              !isControlsInteractive ||
              controlDescriptor.isPending() ||
              !descriptorOptionValues.length ||
              isCapabilityUnavailable()),
            controlDescriptor.trigger.disabled && controlDescriptor.closeMenu()
        } else {
          if (controlDescriptor.type === 'select') {
            const inputOptionValues = [
              ...new Set<string>(
                (getEntityAttributes().options || [])
                  .map((rawInputOption: any) => String(rawInputOption ?? '').trim())
                  .filter(Boolean),
              ),
            ]
            if (inputOptionValues.length) {
              const existingOptionValues = [...controlDescriptor.input.options].map(
                (htmlOptionEntry) => htmlOptionEntry.value,
              )
              ;(existingOptionValues.length !== inputOptionValues.length ||
                existingOptionValues.some(
                  (existingValue, optionIndex) => existingValue !== inputOptionValues[optionIndex],
                )) &&
                controlDescriptor.input.replaceChildren(
                  ...inputOptionValues.map((inputOptionValue) => {
                    const selectOptionElement = document.createElement('option')
                    return (
                      (selectOptionElement.value = inputOptionValue),
                      (selectOptionElement.textContent = inputOptionValue),
                      selectOptionElement
                    )
                  }),
                )
            }
            const desiredInputValue =
              controlDescriptor.service === 'select_option'
                ? capabilityEntityState?.state
                : getEntityAttributes()[controlDescriptor.dataKey]
            desiredInputValue != null &&
              [...controlDescriptor.input.options].some(
                (matchingOption) => matchingOption.value === String(desiredInputValue),
              ) &&
              (controlDescriptor.input.value = String(desiredInputValue)),
              (controlDescriptor.input.disabled =
                !isControlsInteractive || !inputOptionValues.length || isCapabilityUnavailable())
          } else {
            if (controlDescriptor.type === 'percentage-options') {
              const purifierPercentage = Number(getEntityAttributes().percentage),
                activeSpeedPercentage =
                  purifierPercentage <= 0 || !Number.isFinite(purifierPercentage)
                    ? 0
                    : purifierPercentage <= 49
                      ? 33
                      : purifierPercentage <= 82
                        ? 66
                        : 100
              controlDescriptor.buttons.forEach((speedButton: any) =>
                speedButton.classList.toggle(
                  'active',
                  isPowerVisualActive && Number(speedButton.dataset.percentage) === activeSpeedPercentage,
                ),
              )
            } else {
              if (['number', 'input_number'].includes(capabilityDomain)) {
                const speedMinimum = Number.isFinite(Number(getEntityAttributes().min))
                    ? Number(getEntityAttributes().min)
                    : 0,
                  speedMaximum = Number.isFinite(Number(getEntityAttributes().max))
                    ? Number(getEntityAttributes().max)
                    : 100,
                  speedStep =
                    Number.isFinite(Number(getEntityAttributes().step)) && Number(getEntityAttributes().step) > 0
                      ? Number(getEntityAttributes().step)
                      : 1
                ;(controlDescriptor.input.min = String(speedMinimum)),
                  (controlDescriptor.input.max = String(speedMaximum)),
                  (controlDescriptor.input.step = String(speedStep))
              }
              const purifierLevelValue =
                controlDescriptor.dataKey === 'state'
                  ? Number(capabilityEntityState?.state)
                  : Number(getEntityAttributes()[controlDescriptor.dataKey])
              Number.isFinite(purifierLevelValue) && (controlDescriptor.input.value = String(purifierLevelValue)),
                syncHtmlRangeProgress(controlDescriptor.input),
                (controlDescriptor.output.textContent = Number.isFinite(purifierLevelValue)
                  ? '' + purifierLevelValue + (getEntityAttributes().unit_of_measurement || '%')
                  : '--')
            }
          }
        }
      }
  }
  return (
    (capabilityControlsSection.syncCapabilityState = syncEntityState),
    (capabilityControlsSection.cleanupCapabilityDetails = () => {
      for (const closeableDescriptor of controlDescriptors) closeableDescriptor.closeMenu?.()
    }),
    syncEntityState(capabilityEntityState),
    capabilityControlsSection
  )
}

export function createClimateDetailsControls(
  this: PanelRenderer,
  climateDetailsEntityId: any,
  climateState: any,
  {
    interactive: isClimateInteractive = true,
    onPowerChange: onClimatePowerChange = null,
    onVisualChange: onClimateVisualChange = null,
    modeColors: climateModeColors = {} as Record<string, string>,
    deviceType: climateStructureType = 'air-conditioner',
  }: any = {},
): ComponentControllerElement {
  const climateNormalizedCapabilities = normalizeClimateCapabilities(climateState),
    climateAttributes = climateNormalizedCapabilities.attributes,
    climateEntityDomain = String(climateDetailsEntityId || '').split('.', 1)[0],
    climateModeOptionLabels = {
      entityId: climateDetailsEntityId,
      entityMetadata: this.entityMetadata,
      entityTranslations: this.entityTranslations,
    },
    climateDetailsPanel: ComponentControllerElement = document.createElement('section')
  ;(climateDetailsPanel.className = 'hb-climate-details-controls'),
    (climateDetailsPanel.dataset.climateDeviceType = climateStructureType),
    (climateDetailsPanel.dataset.climateStructureKey = climateControlStructureKey(
      climateDetailsEntityId,
      climateState,
      climateStructureType,
    )),
    (climateDetailsPanel.inert = !isClimateInteractive)
  const currentTemperature = climateNormalizedCapabilities.currentTemperature,
    capabilityTargetTemperature = climateNormalizedCapabilities.targetTemperature,
    minimumTemperature = climateNormalizedCapabilities.minimumTemperature,
    maximumTemperature = climateNormalizedCapabilities.maximumTemperature,
    temperatureStep = climateNormalizedCapabilities.temperatureStep,
    supportsTargetTemperature =
      ['climate', 'water_heater'].includes(climateEntityDomain) &&
      climateNormalizedCapabilities.supportsTargetTemperature,
    isWaterHeater = climateEntityDomain === 'water_heater'
  climateDetailsPanel.classList.toggle('without-temperature', !supportsTargetTemperature)
  let targetTemperatureValue = supportsTargetTemperature ? capabilityTargetTemperature : minimumTemperature,
    temperatureCommitTimer: any = null,
    temperatureSyncTimer: any = null,
    temperatureControlTimer: any = null
  const applyCommittedTemperature = () => {
      ;(temperatureCommitTimer = null),
        window.clearTimeout(temperatureSyncTimer),
        window.clearTimeout(temperatureControlTimer),
        (temperatureSyncTimer = null),
        (temperatureControlTimer = null)
    },
    commitTemperature = (nextTemperature: any) => {
      ;(temperatureCommitTimer = nextTemperature),
        window.clearTimeout(temperatureSyncTimer),
        window.clearTimeout(temperatureControlTimer),
        (temperatureControlTimer = null),
        (temperatureSyncTimer = window.setTimeout(() => {
          ;(temperatureCommitTimer = null), (temperatureSyncTimer = null)
        }, 8000))
    },
    applyLocalTemperature = () => {
      window.clearTimeout(temperatureControlTimer),
        (temperatureControlTimer = window.setTimeout(applyCommittedTemperature, 2500))
    },
    climateThermostatSection = document.createElement('section')
  climateThermostatSection.className = 'hb-climate-thermostat'
  const temperatureDecreaseButton = document.createElement('button')
  ;(temperatureDecreaseButton.type = 'button'),
    (temperatureDecreaseButton.className = 'hb-climate-temperature-step'),
    (temperatureDecreaseButton.textContent = '−'),
    temperatureDecreaseButton.setAttribute('aria-label', '降低设定温度')
  const temperatureDialBox = domElement(document, 'div', 'hb-climate-temperature-dial')
  const temperatureArcStartIcon = document.createElement('i')
  ;(temperatureArcStartIcon.className = 'hb-climate-arc-cap start'),
    temperatureArcStartIcon.setAttribute('aria-hidden', 'true')
  const temperatureArcEndIcon = document.createElement('i')
  ;(temperatureArcEndIcon.className = 'hb-climate-arc-cap end'),
    temperatureArcEndIcon.setAttribute('aria-hidden', 'true')
  const temperatureThumbButton = uiButton(document, {
    className: 'hb-climate-temperature-thumb',
    ariaLabel: '拖动调节设定温度',
  })
  const temperatureContentBox = domElement(document, 'div', 'hb-climate-temperature-content')
  const temperatureSettingCaption = domElement(document, 'small', null, '设定温度')
  const temperatureValueLabel = document.createElement('strong'),
    temperatureCurrentLabel = document.createElement('span')
  ;(temperatureCurrentLabel.textContent = Number.isFinite(currentTemperature)
    ? '当前温度 ' + currentTemperature + '°C'
    : '当前温度 --'),
    temperatureContentBox.append(temperatureSettingCaption, temperatureValueLabel, temperatureCurrentLabel),
    temperatureDialBox.append(
      temperatureArcStartIcon,
      temperatureArcEndIcon,
      temperatureThumbButton,
      temperatureContentBox,
    )
  const temperatureIncreaseButton = document.createElement('button')
  ;(temperatureIncreaseButton.type = 'button'),
    (temperatureIncreaseButton.className = 'hb-climate-temperature-step'),
    (temperatureIncreaseButton.textContent = '+'),
    temperatureIncreaseButton.setAttribute('aria-label', '提高设定温度')
  let climateDetailsSnapshot = climateState
  const blendAccentColor = (accentColor: any, targetColor: string, ratio: number) => {
      const normalizedAccent = String(accentColor || '').trim()
      return /^#[0-9a-f]{3}([0-9a-f]{3})?$/i.test(normalizedAccent)
        ? mixHexColor(normalizedAccent, targetColor, ratio)
        : `color-mix(in srgb, ${normalizedAccent} ${Math.round((1 - ratio) * 100)}%, ${targetColor})`
    },
    climateEffectMode = (climateStateArg: any) => climateEffectModeImpl(climateStateArg, climateStructureType),
    syncClimateDetails = (nextClimateState = climateDetailsSnapshot) => {
      climateDetailsSnapshot = nextClimateState || climateDetailsSnapshot
      const climateVisualModeName = climateEffectMode(climateDetailsSnapshot),
        accentBlendAmount = Math.max(
          0,
          Math.min(
            1,
            (targetTemperatureValue - minimumTemperature) /
              Math.max(temperatureStep, maximumTemperature - minimumTemperature),
          ),
        ),
        climateDetailsAccent =
          climateVisualModeName === 'cool'
            ? climateModeColors.cool || 'var(--wk-vis-climate-cool, #73c8ff)'
            : climateVisualModeName === 'heat'
              ? climateModeColors.heat || 'var(--wk-vis-climate-heat, #ff8a65)'
              : climateVisualModeName === 'dry'
                ? climateModeColors.dry || 'var(--wk-vis-climate-dry, #63d2c3)'
                : climateVisualModeName === 'fan'
                  ? climateModeColors.fan || 'var(--wk-vis-climate-fan, #dfeaf2)'
                  : climateModeColors.other || 'var(--wk-vis-climate-other, #c9a26d)',
        climateDarkAccentColor =
          climateVisualModeName === 'off'
            ? 'var(--wk-vis-climate-off, #65717a)'
            : climateVisualModeName === 'cool'
              ? blendAccentColor(climateDetailsAccent, '#ffffff', accentBlendAmount * 0.32)
              : climateVisualModeName === 'heat'
                ? blendAccentColor(climateDetailsAccent, '#ffffff', (1 - accentBlendAmount) * 0.3)
                : climateDetailsAccent
      ;(climateDetailsPanel.dataset.climateVisualMode = climateVisualModeName),
        climateVisualModeName !== 'off' &&
          (climateDetailsPanel.dataset.lastClimateMode = String(climateDetailsSnapshot?.state || 'auto'))
      const mixedColor = blendAccentColor(climateDarkAccentColor, '#11171c', 0.72)
      climateDetailsPanel.style.setProperty('--hb-climate-accent', climateDarkAccentColor),
        climateDetailsPanel.style.setProperty('--hb-climate-accent-soft', mixedColor)
      const isClimateRunningState = climateIsRunning(climateDetailsSnapshot, climateStructureType)
      climateDetailsPanel.classList.toggle('is-running', isClimateRunningState),
        onClimateVisualChange?.({
          mode: climatePresentationMode(climateDetailsSnapshot, climateStructureType),
          visualMode: climateVisualModeName,
          running: isClimateRunningState,
          accentColor: climateDarkAccentColor,
          accentSoft: mixedColor,
          targetTemperature: supportsTargetTemperature ? targetTemperatureValue : null,
        })
      const currentTemperatureValue = normalizeClimateCapabilities(climateDetailsSnapshot).currentTemperature
      temperatureCurrentLabel.textContent =
        currentTemperatureValue !== null ? '当前温度 ' + currentTemperatureValue + '°C' : '当前温度 --'
      const climateServiceStateKey = (climateServiceName: any) =>
        climateServiceName === 'set_hvac_mode'
          ? climateDetailsSnapshot?.state
          : climateServiceName === 'set_fan_mode'
            ? climateDetailsSnapshot?.attributes?.fan_mode
            : climateServiceName === 'set_swing_mode'
              ? climateDetailsSnapshot?.attributes?.swing_mode
              : climateServiceName === 'set_swing_horizontal_mode'
                ? climateDetailsSnapshot?.attributes?.swing_horizontal_mode
                : climateServiceName === 'set_preset_mode'
                  ? climateDetailsSnapshot?.attributes?.preset_mode
                  : climateServiceName === 'set_operation_mode'
                    ? climateDetailsSnapshot?.attributes?.operation_mode
                    : null
      for (const climateServiceButton of climateDetailsPanel.querySelectorAll<HTMLElement>(
        'button[data-climate-service]',
      )) {
        const climateService = climateServiceButton.dataset.climateService,
          climateServiceValue = climateServiceStateKey(climateService)
        climateServiceButton.classList.toggle(
          'active',
          climateServiceButton.dataset.climateValue === String(climateServiceValue ?? ''),
        )
      }
      for (const climateSelectContainer of climateDetailsPanel.querySelectorAll<HTMLElement>(
        '.hb-climate-select[data-climate-service]',
      )) {
        const currentClimateServiceValue = String(
          climateServiceStateKey(climateSelectContainer.dataset.climateService) ?? '',
        )
        climateSelectContainer.dataset.currentValue = currentClimateServiceValue
        const selectedClimateOption = Array.from(
            climateSelectContainer.querySelectorAll<HTMLElement>('[role="option"]'),
          ).find(
            (climateOptionCandidateElement) =>
              climateOptionCandidateElement.dataset.value === currentClimateServiceValue,
          ),
          climateSelectTriggerLabel = climateSelectContainer.querySelector<HTMLElement>(
            '.hb-climate-select-trigger > span',
          )
        climateSelectTriggerLabel &&
          ((climateSelectTriggerLabel.textContent =
            selectedClimateOption?.textContent || currentClimateServiceValue || '请选择'),
          (climateSelectTriggerLabel.title = climateSelectTriggerLabel.textContent)),
          climateSelectContainer.querySelectorAll<HTMLElement>('[role="option"]').forEach((climateOptionElement) => {
            const isClimateOptionSelected = climateOptionElement.dataset.value === currentClimateServiceValue
            climateOptionElement.classList.toggle('active', isClimateOptionSelected),
              climateOptionElement.setAttribute('aria-selected', String(isClimateOptionSelected))
          })
      }
    },
    commitClimateChange = (isForcedCommit = false) => {
      temperatureValueLabel.innerHTML = supportsTargetTemperature ? targetTemperatureValue + '<small>°C</small>' : '--'
      const temperatureProgressValue =
          ((targetTemperatureValue - minimumTemperature) /
            Math.max(temperatureStep, maximumTemperature - minimumTemperature)) *
          75,
        temperatureProgress = Math.max(0, Math.min(75, temperatureProgressValue))
      temperatureDialBox.style.setProperty('--hb-climate-temperature-progress', temperatureProgress + '%'),
        temperatureDialBox.style.setProperty(
          '--hb-climate-thumb-angle',
          225 + (temperatureProgress / 75) * 270 + 'deg',
        ),
        temperatureThumbButton.setAttribute('aria-valuemin', String(minimumTemperature)),
        temperatureThumbButton.setAttribute('aria-valuemax', String(maximumTemperature)),
        temperatureThumbButton.setAttribute('aria-valuenow', String(targetTemperatureValue)),
        temperatureThumbButton.setAttribute('aria-valuetext', targetTemperatureValue + '°C')
      const temperatureStepEpsilon = Math.max(0.001, temperatureStep / 2)
      ;(temperatureDecreaseButton.disabled =
        !supportsTargetTemperature || targetTemperatureValue <= minimumTemperature + temperatureStepEpsilon),
        (temperatureIncreaseButton.disabled =
          !supportsTargetTemperature || targetTemperatureValue >= maximumTemperature - temperatureStepEpsilon),
        (temperatureDecreaseButton.title = '最低 ' + minimumTemperature + '°C'),
        (temperatureIncreaseButton.title = '最高 ' + maximumTemperature + '°C'),
        syncClimateDetails(),
        isForcedCommit &&
          (temperatureValueLabel.classList.remove('is-changing'),
          window.requestAnimationFrame(() => temperatureValueLabel.classList.add('is-changing')))
    }
  let committedTemperature = targetTemperatureValue
  const pendingTemperatures: any = []
  let activePendingTemperature: any = null,
    previousTemperature = targetTemperatureValue,
    isStepPending = false,
    stepTimerId: any = null
  const areTemperaturesEqual = (temperatureA: any, temperatureB: any) =>
      temperatureA !== null && temperatureB !== null && Math.abs(temperatureA - temperatureB) < 1e-8,
    getPendingTemperature = () => pendingTemperatures.at(-1) ?? activePendingTemperature,
    resetPendingTemperatureQueue = () => {
      const pendingTemperature = getPendingTemperature()
      pendingTemperature !== null && commitTemperature(pendingTemperature)
    },
    flushPendingTemperatures = async () => {
      if ((window.clearTimeout(stepTimerId), (stepTimerId = null), isStepPending || !pendingTemperatures.length)) return
      const shift = pendingTemperatures.shift()
      if (((activePendingTemperature = shift), areTemperaturesEqual(shift, committedTemperature))) {
        ;(activePendingTemperature = null),
          resetPendingTemperatureQueue(),
          pendingTemperatures.length && (stepTimerId = window.setTimeout(flushPendingTemperatures, 220))
        return
      }
      isStepPending = true
      try {
        await this.callEntityService(
          climateEntityDomain === 'climate' ? 'climate' : climateEntityDomain,
          'set_temperature',
          climateDetailsEntityId,
          {
            temperature: shift,
          },
        ),
          (committedTemperature = shift),
          climateEntityDomain !== 'water_heater' && onClimatePowerChange?.(true)
      } catch (temperatureCommitError: any) {
        ;(pendingTemperatures.length = 0),
          applyCommittedTemperature(),
          (previousTemperature = committedTemperature),
          (targetTemperatureValue = committedTemperature),
          commitClimateChange(true),
          this.options.onError?.(temperatureCommitError)
      } finally {
        ;(isStepPending = false),
          (activePendingTemperature = null),
          resetPendingTemperatureQueue(),
          pendingTemperatures.length && (stepTimerId = window.setTimeout(flushPendingTemperatures, 220))
      }
    },
    applyTemperatureChange = ({ preserveIntermediateSteps: shouldPreserveIntermediateSteps = true } = {}) => {
      const newTemperature = targetTemperatureValue
      previousTemperature = newTemperature
      const latestTemperatureEntry = pendingTemperatures.at(-1) ?? activePendingTemperature ?? committedTemperature
      if (areTemperaturesEqual(newTemperature, latestTemperatureEntry)) {
        resetPendingTemperatureQueue()
        return
      }
      if (shouldPreserveIntermediateSteps && isWaterHeater) {
        const previousPendingTemperature =
          pendingTemperatures.at(-2) ?? activePendingTemperature ?? committedTemperature
        pendingTemperatures.length && areTemperaturesEqual(newTemperature, previousPendingTemperature)
          ? pendingTemperatures.pop()
          : pendingTemperatures.push(newTemperature)
      } else (pendingTemperatures.length = 0), pendingTemperatures.push(newTemperature)
      resetPendingTemperatureQueue(),
        isStepPending ||
          (window.clearTimeout(stepTimerId), (stepTimerId = window.setTimeout(flushPendingTemperatures, 160)))
    },
    adjustTemperatureByStep = (stepDirection: any) => {
      if (!isClimateInteractive || !supportsTargetTemperature) return
      const initialTemperature = targetTemperatureValue,
        temperatureStepDecimals = String(temperatureStep).split('.')[1]?.length || 0
      ;(targetTemperatureValue = Number(
        Math.max(
          minimumTemperature,
          Math.min(maximumTemperature, targetTemperatureValue + stepDirection * temperatureStep),
        ).toFixed(temperatureStepDecimals),
      )),
        targetTemperatureValue !== initialTemperature && (commitClimateChange(true), applyTemperatureChange())
    },
    temperatureFromPointer = (pointerEvent: any) => {
      const temperatureDialBounds = temperatureDialBox.getBoundingClientRect(),
        dialCenterX = temperatureDialBounds.left + temperatureDialBounds.width / 2,
        dialCenterY = temperatureDialBounds.top + temperatureDialBounds.height / 2,
        pointerOffsetX = pointerEvent.clientX - dialCenterX,
        pointerOffsetY = pointerEvent.clientY - dialCenterY,
        pointerAngleDeg = ((Math.atan2(pointerOffsetX, -pointerOffsetY) * 180) / Math.PI + 360) % 360
      let normalizedAngleDeg
      pointerAngleDeg >= 225
        ? (normalizedAngleDeg = pointerAngleDeg)
        : pointerAngleDeg <= 135
          ? (normalizedAngleDeg = pointerAngleDeg + 360)
          : (normalizedAngleDeg = pointerAngleDeg <= 180 ? 495 : 225)
      const angleRatio = Math.max(0, Math.min(1, (normalizedAngleDeg - 225) / 270)),
        dialStepDecimals = String(temperatureStep).split('.')[1]?.length || 0
      return Number(
        (
          minimumTemperature +
          Math.round(((maximumTemperature - minimumTemperature) * angleRatio) / temperatureStep) * temperatureStep
        ).toFixed(dialStepDecimals),
      )
    }
  let activePointer: any = null
  temperatureDialBox.addEventListener('pointerdown', (createClimateDetailsControlsPointerDownEvent) => {
    if (!isClimateInteractive || !supportsTargetTemperature) return
    const temperatureDialRect = temperatureDialBox.getBoundingClientRect(),
      dialRadius = Math.min(temperatureDialRect.width, temperatureDialRect.height) / 2,
      dialPointDistance = Math.hypot(
        createClimateDetailsControlsPointerDownEvent.clientX -
          (temperatureDialRect.left + temperatureDialRect.width / 2),
        createClimateDetailsControlsPointerDownEvent.clientY -
          (temperatureDialRect.top + temperatureDialRect.height / 2),
      )
    ;(createClimateDetailsControlsPointerDownEvent.target !== temperatureThumbButton &&
      Math.abs(dialPointDistance - dialRadius) > 34) ||
      (createClimateDetailsControlsPointerDownEvent.preventDefault(),
      (activePointer = {
        pointerId: createClimateDetailsControlsPointerDownEvent.pointerId,
        previous: targetTemperatureValue,
      }),
      temperatureDialBox.setPointerCapture(createClimateDetailsControlsPointerDownEvent.pointerId),
      temperatureDialBox.classList.add('is-dragging'),
      (targetTemperatureValue = temperatureFromPointer(createClimateDetailsControlsPointerDownEvent)),
      commitClimateChange())
  }),
    temperatureDialBox.addEventListener('pointermove', (createClimateDetailsControlsPointerMoveEvent) => {
      !activePointer ||
        createClimateDetailsControlsPointerMoveEvent.pointerId !== activePointer.pointerId ||
        ((targetTemperatureValue = temperatureFromPointer(createClimateDetailsControlsPointerMoveEvent)),
        commitClimateChange())
    })
  const endTemperatureDrag = (createClimateDetailsControlsPointerUpEvent: any) => {
    if (!activePointer || createClimateDetailsControlsPointerUpEvent.pointerId !== activePointer.pointerId) return
    const previous = activePointer.previous
    ;(activePointer = null),
      temperatureDialBox.classList.remove('is-dragging'),
      temperatureDialBox.hasPointerCapture(createClimateDetailsControlsPointerUpEvent.pointerId) &&
        temperatureDialBox.releasePointerCapture(createClimateDetailsControlsPointerUpEvent.pointerId),
      commitClimateChange(true),
      targetTemperatureValue !== previous &&
        applyTemperatureChange({
          preserveIntermediateSteps: false,
        })
  }
  temperatureDialBox.addEventListener('pointerup', endTemperatureDrag),
    temperatureDialBox.addEventListener('pointercancel', endTemperatureDrag),
    (temperatureThumbButton.disabled = !supportsTargetTemperature),
    temperatureDecreaseButton.addEventListener('click', () => adjustTemperatureByStep(-1)),
    temperatureIncreaseButton.addEventListener('click', () => adjustTemperatureByStep(1)),
    commitClimateChange(),
    climateThermostatSection.append(temperatureDecreaseButton, temperatureDialBox, temperatureIncreaseButton),
    supportsTargetTemperature && climateDetailsPanel.append(climateThermostatSection)
  const waterHeaterControlPanel = climateStructureType === 'water-heater' ? document.createElement('section') : null
  waterHeaterControlPanel &&
    ((waterHeaterControlPanel.className = 'hb-water-heater-control-panel'),
    (waterHeaterControlPanel.dataset.controlSource = 'primary-entity'),
    climateDetailsPanel.append(waterHeaterControlPanel),
    (climateDetailsPanel.waterHeaterControlPanel = waterHeaterControlPanel))
  const createClimateDetailsGroup = ({
      label: groupLabel,
      values: optionValues,
      current: currentOptionValue,
      service: createClimateDetailsGroupServiceName,
      dataKey: servicePayloadField,
      labels: optionLabels = {},
      icons: optionIcons = {},
      className: extraClassName = '',
      domain: createClimateDetailsGroupServiceDomain = 'climate',
      presentation: presentationMode = 'auto',
    }: any) => {
      const normalizedOptionValues = [
        ...new Set(
          (Array.isArray(optionValues) ? optionValues : [])
            .map((rawOptionValue) => String(rawOptionValue ?? '').trim())
            .filter(Boolean),
        ),
      ]
      if (!normalizedOptionValues.length) return
      const resolvedPresentation =
          presentationMode === 'auto'
            ? climateOptionPresentation(normalizedOptionValues, optionLabels)
            : presentationMode,
        detailsGroupElement = document.createElement('div')
      ;(detailsGroupElement.className = ('hb-climate-details-group ' + extraClassName).trim()),
        waterHeaterControlPanel && (detailsGroupElement.dataset.controlSource = 'primary-entity')
      const detailsGroupLabel = document.createElement('strong')
      if (((detailsGroupLabel.textContent = groupLabel), resolvedPresentation === 'select')) {
        detailsGroupElement.classList.add('select-options')
        const selectWrapper = document.createElement('div')
        ;(selectWrapper.className = 'hb-climate-select'),
          (selectWrapper.dataset.climateService = createClimateDetailsGroupServiceName),
          (selectWrapper.dataset.currentValue = String(currentOptionValue ?? ''))
        const selectTriggerButton = uiButton(document, {
          className: 'hb-climate-select-trigger',
          ariaLabel: groupLabel,
        })
        selectTriggerButton.setAttribute('aria-haspopup', 'listbox'),
          selectTriggerButton.setAttribute('aria-expanded', 'false'),
          (selectTriggerButton.disabled = !isClimateInteractive)
        const selectTriggerLabel = document.createElement('span'),
          selectCaretIcon = document.createElement('i')
        selectCaretIcon.setAttribute('aria-hidden', 'true'),
          selectTriggerButton.append(selectTriggerLabel, selectCaretIcon)
        const selectMenuElement = document.createElement('div')
        ;(selectMenuElement.className = 'hb-climate-select-menu'),
          (selectMenuElement.id = 'hb-climate-select-' + randomUUID()),
          selectMenuElement.setAttribute('role', 'listbox'),
          selectMenuElement.setAttribute('aria-label', groupLabel),
          selectMenuElement.setAttribute('popover', 'auto'),
          (selectMenuElement.hidden = true),
          selectTriggerButton.setAttribute('aria-controls', selectMenuElement.id)
        let isMenuBusy = false
        const isSelectMenuOpen = () => {
            try {
              return selectMenuElement.matches(':popover-open')
            } catch {
              return selectMenuElement.dataset.open === 'true'
            }
          },
          applySelectValue = (selectedValue: any) => {
            const normalizedSelectedValue = String(selectedValue ?? '')
            selectWrapper.dataset.currentValue = normalizedSelectedValue
            const selectedMenuOption = Array.from(
              selectMenuElement.querySelectorAll<HTMLElement>('[role="option"]'),
            ).find((optionMatchElement) => optionMatchElement.dataset.value === normalizedSelectedValue)
            ;(selectTriggerLabel.textContent = selectedMenuOption?.textContent || normalizedSelectedValue || '请选择'),
              (selectTriggerLabel.title = selectTriggerLabel.textContent),
              selectMenuElement.querySelectorAll<HTMLElement>('[role="option"]').forEach((menuOptionElement) => {
                const isMenuOptionSelected = menuOptionElement.dataset.value === normalizedSelectedValue
                menuOptionElement.classList.toggle('active', isMenuOptionSelected),
                  menuOptionElement.setAttribute('aria-selected', String(isMenuOptionSelected))
              })
          },
          positionSelectMenu = () => {
            if (!isSelectMenuOpen() && selectMenuElement.hidden) return
            // 缩放弹窗里菜单要按锚点的视觉缩放反向补偿，并夹在可视区内（`createScaledPopupMenu` 同款几何）。
            positionScaledPopupMenu(selectTriggerButton, selectMenuElement, {
              minWidth: 190,
              maxHeight: 360,
              margin: 10,
              gap: 5,
            })
          },
          openSelectMenu = () => {
            isSelectMenuOpen() && typeof selectMenuElement.hidePopover == 'function' && selectMenuElement.hidePopover(),
              (selectMenuElement.hidden = true),
              (selectMenuElement.dataset.open = 'false'),
              selectTriggerButton.setAttribute('aria-expanded', 'false')
          },
          closeSelectMenu = (shouldFocusTrigger = false) => {
            selectTriggerButton.disabled ||
              isMenuBusy ||
              ((selectMenuElement.hidden = false),
              typeof selectMenuElement.showPopover == 'function'
                ? selectMenuElement.showPopover()
                : (selectMenuElement.dataset.open = 'true'),
              selectTriggerButton.setAttribute('aria-expanded', 'true'),
              positionSelectMenu(),
              shouldFocusTrigger &&
                (
                  selectMenuElement.querySelector<HTMLElement>('[aria-selected="true"]') ||
                  selectMenuElement.querySelector<HTMLElement>('[role="option"]')
                )?.focus())
          },
          selectClimateOption = async (optionValue: any) => {
            if (!isClimateInteractive || isMenuBusy) return
            const currentValue = selectWrapper.dataset.currentValue
            ;(isMenuBusy = true), (selectTriggerButton.disabled = true), openSelectMenu(), applySelectValue(optionValue)
            try {
              await this.callEntityService(
                createClimateDetailsGroupServiceDomain,
                createClimateDetailsGroupServiceName,
                climateDetailsEntityId,
                {
                  [servicePayloadField]: optionValue,
                },
              )
              const detailsGroupOptions = {
                ...(climateDetailsSnapshot?.attributes || {}),
                [servicePayloadField]: optionValue,
              }
              if (createClimateDetailsGroupServiceName === 'set_hvac_mode')
                (climateDetailsSnapshot = {
                  ...(climateDetailsSnapshot || {}),
                  state: optionValue,
                  attributes: {
                    ...detailsGroupOptions,
                    hvac_action:
                      optionValue === 'cool'
                        ? 'cooling'
                        : optionValue === 'heat'
                          ? 'heating'
                          : optionValue === 'off'
                            ? 'off'
                            : optionValue,
                  },
                }),
                  onClimatePowerChange?.(optionValue !== 'off')
              else {
                if (createClimateDetailsGroupServiceName === 'set_preset_mode') {
                  const isClimateActive =
                      climateStructureType === 'bath-heater' &&
                      ['idle', 'standby', '待机', '关闭'].includes(String(optionValue).trim().toLowerCase()),
                    unknownStateText =
                      climateDetailsPanel.dataset.lastClimateMode ||
                      climateNormalizedCapabilities.hvacModes.find(
                        (hvacModeCandidate) => hvacModeCandidate !== 'off',
                      ) ||
                      (climateEntityDomain === 'fan' ? 'on' : 'auto'),
                    climateStateOptions = {
                      ...(climateDetailsSnapshot || {}),
                      state: isClimateActive
                        ? 'off'
                        : climateIsPoweredOn(climateDetailsSnapshot, climateStructureType)
                          ? climateDetailsSnapshot?.state
                          : unknownStateText,
                      attributes: {
                        ...detailsGroupOptions,
                        preset_mode: optionValue,
                      },
                    },
                    effectMode = climateEffectModeImpl(climateStateOptions, climateStructureType)
                  ;(climateStateOptions.attributes.hvac_action = isClimateActive
                    ? 'idle'
                    : effectMode === 'cool'
                      ? 'cooling'
                      : effectMode === 'heat'
                        ? 'heating'
                        : 'fan'),
                    (climateDetailsSnapshot = climateStateOptions),
                    onClimatePowerChange?.(!isClimateActive)
                } else
                  createClimateDetailsGroupServiceName === 'set_operation_mode'
                    ? ((climateDetailsSnapshot = {
                        ...(climateDetailsSnapshot || {}),
                        state: optionValue === 'off' ? 'off' : 'on',
                        attributes: {
                          ...detailsGroupOptions,
                          operation_mode: optionValue,
                        },
                      }),
                      onClimatePowerChange?.(optionValue !== 'off'))
                    : (climateDetailsSnapshot = {
                        ...(climateDetailsSnapshot || {}),
                        attributes: detailsGroupOptions,
                      })
              }
              syncClimateDetails()
            } catch (climateUpdateError: any) {
              applySelectValue(currentValue), this.options.onError?.(climateUpdateError)
            } finally {
              ;(isMenuBusy = false), (selectTriggerButton.disabled = !isClimateInteractive)
            }
          }
        for (const climateModeValue of normalizedOptionValues) {
          const climateOptionButton = document.createElement('button')
          ;(climateOptionButton.type = 'button'),
            (climateOptionButton.className = 'hb-climate-select-option'),
            climateOptionButton.setAttribute('role', 'option'),
            (climateOptionButton.dataset.value = climateModeValue),
            (climateOptionButton.textContent = optionLabels[climateModeValue] || climateModeValue),
            (climateOptionButton.title = climateOptionButton.textContent),
            climateOptionButton.addEventListener('click', () => selectClimateOption(climateModeValue)),
            selectMenuElement.append(climateOptionButton)
        }
        applySelectValue(String(currentOptionValue ?? '')),
          selectTriggerButton.addEventListener('click', () => {
            isSelectMenuOpen() || selectMenuElement.dataset.open === 'true' ? openSelectMenu() : closeSelectMenu()
          }),
          selectTriggerButton.addEventListener('keydown', (triggerKeyEvent) => {
            ;['ArrowDown', 'ArrowUp', 'Enter', ' '].includes(triggerKeyEvent.key) &&
              (triggerKeyEvent.preventDefault(), closeSelectMenu(true))
          }),
          selectMenuElement.addEventListener('keydown', (menuKeyEvent) => {
            const menuOptions = [...selectMenuElement.querySelectorAll<HTMLElement>('[role="option"]')],
              focusedMenuOptionIndex = menuOptions.findIndex(
                (menuOptionElement) => menuOptionElement === document.activeElement,
              )
            if (menuKeyEvent.key === 'Escape')
              menuKeyEvent.preventDefault(),
                menuKeyEvent.stopPropagation(),
                openSelectMenu(),
                selectTriggerButton.focus()
            else {
              if (menuKeyEvent.key === 'ArrowDown' || menuKeyEvent.key === 'ArrowUp') {
                menuKeyEvent.preventDefault()
                const keyDirection = menuKeyEvent.key === 'ArrowDown' ? 1 : -1
                menuOptions[(focusedMenuOptionIndex + keyDirection + menuOptions.length) % menuOptions.length]?.focus()
              } else
                (menuKeyEvent.key === 'Enter' || menuKeyEvent.key === ' ') &&
                  (menuKeyEvent.preventDefault(), clickFocusedElement())
            }
          }),
          selectMenuElement.addEventListener('toggle', (toggleEvent) => {
            const isMenuOpen = toggleEvent.newState === 'open'
            ;(selectMenuElement.hidden = !isMenuOpen),
              (selectMenuElement.dataset.open = String(isMenuOpen)),
              selectTriggerButton.setAttribute('aria-expanded', String(isMenuOpen)),
              isMenuOpen && positionSelectMenu()
          }),
          selectWrapper.append(selectTriggerButton, selectMenuElement),
          detailsGroupElement.append(detailsGroupLabel, selectWrapper),
          (waterHeaterControlPanel || climateDetailsPanel).append(detailsGroupElement)
        return
      }
      const detailsOptionsWrapper = domElement(document, 'div', 'hb-climate-details-options')
      for (const detailsOptionValue of normalizedOptionValues) {
        const detailsOptionButton = document.createElement('button')
        ;(detailsOptionButton.type = 'button'),
          (detailsOptionButton.dataset.climateService = createClimateDetailsGroupServiceName),
          (detailsOptionButton.dataset.climateValue = detailsOptionValue)
        const detailsOptionIcon = document.createElement('i')
        detailsOptionIcon.setAttribute('aria-hidden', 'true'),
          optionIcons[detailsOptionValue] &&
            detailsOptionIcon.append(createUiIcon(document, optionIcons[detailsOptionValue]))
        const detailsOptionLabel = document.createElement('span')
        ;(detailsOptionLabel.textContent = optionLabels[detailsOptionValue] || detailsOptionValue),
          detailsOptionButton.append(detailsOptionIcon, detailsOptionLabel),
          detailsOptionButton.classList.toggle('active', detailsOptionValue === currentOptionValue),
          detailsOptionButton.addEventListener('click', async () => {
            if (!isClimateInteractive) return
            const isDetailActive =
              climateStructureType === 'bath-heater' &&
              createClimateDetailsGroupServiceName === 'set_preset_mode' &&
              ['idle', 'standby', '待机', '关闭'].includes(String(detailsOptionValue).trim().toLowerCase())
            detailsOptionsWrapper.querySelectorAll('button').forEach((disabledOptionButton) => {
              disabledOptionButton.disabled = true
            })
            try {
              if (
                (await this.callEntityService(
                  createClimateDetailsGroupServiceDomain,
                  createClimateDetailsGroupServiceName,
                  climateDetailsEntityId,
                  {
                    [servicePayloadField]: detailsOptionValue,
                  },
                ),
                isDetailActive)
              ) {
                const powerCommand = climatePowerCommand(
                  climateDetailsEntityId,
                  climateDetailsSnapshot,
                  false,
                  'bath-heater',
                )
                await this.callEntityService(
                  powerCommand.domain,
                  powerCommand.service,
                  climateDetailsEntityId,
                  powerCommand.data,
                )
              }
              if (
                (detailsOptionsWrapper
                  .querySelectorAll('button')
                  .forEach((activeOptionButton) =>
                    activeOptionButton.classList.toggle('active', activeOptionButton === detailsOptionButton),
                  ),
                createClimateDetailsGroupServiceName === 'set_hvac_mode')
              ) {
                const hvacActionText =
                  detailsOptionValue === 'cool'
                    ? 'cooling'
                    : detailsOptionValue === 'heat'
                      ? 'heating'
                      : detailsOptionValue === 'off'
                        ? 'off'
                        : detailsOptionValue
                ;(climateDetailsSnapshot = {
                  ...(climateDetailsSnapshot || {}),
                  state: detailsOptionValue,
                  attributes: {
                    ...(climateDetailsSnapshot?.attributes || {}),
                    hvac_action: hvacActionText,
                  },
                }),
                  syncClimateDetails(),
                  onClimatePowerChange?.(detailsOptionValue !== 'off')
              } else {
                if (createClimateDetailsGroupServiceName === 'set_preset_mode') {
                  const isOptionActive = isDetailActive,
                    defaultStateText =
                      climateDetailsPanel.dataset.lastClimateMode ||
                      climateNormalizedCapabilities.hvacModes.find((hvacModeItem) => hvacModeItem !== 'off') ||
                      (climateEntityDomain === 'fan' ? 'on' : 'auto'),
                    waterHeaterStateOptions = {
                      ...(climateDetailsSnapshot || {}),
                      state: isOptionActive
                        ? 'off'
                        : climateIsPoweredOn(climateDetailsSnapshot, climateStructureType)
                          ? climateDetailsSnapshot?.state
                          : defaultStateText,
                      attributes: {
                        ...(climateDetailsSnapshot?.attributes || {}),
                        preset_mode: detailsOptionValue,
                      },
                    },
                    waterHeaterEffectMode = climateEffectModeImpl(waterHeaterStateOptions, climateStructureType)
                  ;(waterHeaterStateOptions.attributes.hvac_action = isOptionActive
                    ? 'idle'
                    : waterHeaterEffectMode === 'cool'
                      ? 'cooling'
                      : waterHeaterEffectMode === 'heat'
                        ? 'heating'
                        : 'fan'),
                    (climateDetailsSnapshot = waterHeaterStateOptions),
                    syncClimateDetails(),
                    onClimatePowerChange?.(!isOptionActive)
                } else
                  createClimateDetailsGroupServiceName === 'set_operation_mode' &&
                    ((climateDetailsSnapshot = {
                      ...(climateDetailsSnapshot || {}),
                      state: detailsOptionValue === 'off' ? 'off' : 'on',
                      attributes: {
                        ...(climateDetailsSnapshot?.attributes || {}),
                        operation_mode: detailsOptionValue,
                      },
                    }),
                    syncClimateDetails(),
                    onClimatePowerChange?.(detailsOptionValue !== 'off'))
              }
            } catch (waterHeaterUpdateError: any) {
              this.options.onError?.(waterHeaterUpdateError)
            } finally {
              detailsOptionsWrapper.querySelectorAll('button').forEach((enabledOptionButton) => {
                enabledOptionButton.disabled = false
              })
            }
          }),
          detailsOptionsWrapper.append(detailsOptionButton)
      }
      detailsGroupElement.append(detailsGroupLabel, detailsOptionsWrapper),
        (waterHeaterControlPanel || climateDetailsPanel).append(detailsGroupElement)
    },
    operationModeValues = climateOperationModeValues(climateState, climateStructureType),
    modeLabelEntries = Object.fromEntries(
      operationModeValues.map((modeValue) => [
        modeValue,
        climateModeLabel(modeValue, climateStructureType, climateModeOptionLabels),
      ]),
    ),
    modeIconEntries = Object.fromEntries(
      operationModeValues.map((iconModeValue) => [iconModeValue, climateModeIcon(iconModeValue, climateStructureType)]),
    )
  createClimateDetailsGroup({
    label: '运行模式',
    values: operationModeValues,
    current: String(
      climateStructureType === 'water-heater' ? climateAttributes.operation_mode || '' : climateState?.state || '',
    ),
    service: climateStructureType === 'water-heater' ? 'set_operation_mode' : 'set_hvac_mode',
    dataKey: climateStructureType === 'water-heater' ? 'operation_mode' : 'hvac_mode',
    labels: modeLabelEntries,
    icons: modeIconEntries,
    className: 'mode-options',
    domain: climateStructureType === 'water-heater' ? 'water_heater' : 'climate',
    presentation: climateOptionPresentation(operationModeValues, modeLabelEntries),
  })
  const fanModes = climateEntityDomain === 'climate' ? climateNormalizedCapabilities.fanModes : []
  if (fanModes.length) {
    const fanModeLabels = {
        silent: '静音',
        low: '低',
        medium: '中',
        high: '高',
        full: '强劲',
        auto: '自动',
        1: '一档',
        2: '二档',
        3: '三档',
        4: '四档',
        5: '五档',
        6: '六档',
        7: '七档',
        max: 'Max档',
      },
      autoFanMode = fanModes.find((fanModeCandidate) =>
        ['auto', '自动'].includes(String(fanModeCandidate).toLowerCase()),
      ),
      manualFanModes = fanModes.filter((fanModeOption) => fanModeOption !== autoFanMode),
      fanSliderSection = document.createElement('section')
    fanSliderSection.className = 'hb-climate-fan-slider'
    const fanSliderHeading = domElement(document, 'span', 'hb-climate-fan-slider-heading')
    const fanSliderIcon = createUiIconSlot(document, 'fan')
    const fanSliderLabel = domElement(document, 'strong', null, '风速')
    const fanSpeedBadge = document.createElement('output'),
      fanModeIndex = Math.max(0, manualFanModes.indexOf(climateAttributes.fan_mode))
    let committedFanModeIndex = fanModeIndex,
      isAutoFanMode = !!(autoFanMode && climateAttributes.fan_mode === autoFanMode),
      fanMode = climateAttributes.fan_mode
    const fanSpeedSlider = document.createElement('input')
    ;(fanSpeedSlider.type = 'range'),
      fanSpeedSlider.classList.add('hb-range'),
      (fanSpeedSlider.min = '0'),
      (fanSpeedSlider.max = String(Math.max(0, manualFanModes.length - 1))),
      (fanSpeedSlider.step = '1'),
      (fanSpeedSlider.value = String(fanModeIndex)),
      (fanSpeedSlider.disabled = manualFanModes.length === 0)
    const fanModeDisplayLabel = (fanModeIndexValue: any) =>
        (fanModeLabels as any)[String(manualFanModes[fanModeIndexValue]).toLowerCase()] ||
        manualFanModes[fanModeIndexValue] ||
        '--',
      fanAutoButton = document.createElement('button')
    ;(fanAutoButton.type = 'button'),
      (fanAutoButton.className = 'hb-climate-fan-auto'),
      (fanAutoButton.textContent = '自动'),
      (fanAutoButton.hidden = !autoFanMode),
      fanAutoButton.classList.toggle('active', isAutoFanMode)
    const resetFanSlider = () => {
      const fanSliderIndex = Number(fanSpeedSlider.value),
        fanProgressPercent = manualFanModes.length > 1 ? (fanSliderIndex / (manualFanModes.length - 1)) * 100 : 100
      ;(fanSpeedBadge.textContent = isAutoFanMode ? '自动' : fanModeDisplayLabel(fanSliderIndex)),
        fanSpeedSlider.style.setProperty('--hb-climate-fan-progress', fanProgressPercent + '%'),
        syncHtmlRangeProgress(fanSpeedSlider)
    }
    fanSliderHeading.append(fanSliderIcon, fanSliderLabel, fanSpeedBadge, fanAutoButton),
      fanSpeedSlider.addEventListener('input', () => {
        ;(isAutoFanMode = false), fanAutoButton.classList.remove('active'), resetFanSlider()
      }),
      fanSpeedSlider.addEventListener('change', async () => {
        if (!isClimateInteractive || !manualFanModes.length) return
        const fanSliderValue = Number(fanSpeedSlider.value),
          selectedFanMode = manualFanModes[fanSliderValue]
        ;(fanSpeedSlider.disabled = true), (fanAutoButton.disabled = true)
        try {
          await this.callEntityService('climate', 'set_fan_mode', climateDetailsEntityId, {
            fan_mode: selectedFanMode,
          }),
            (committedFanModeIndex = fanSliderValue),
            (fanMode = selectedFanMode),
            (isAutoFanMode = false)
        } catch (fanSpeedUpdateError: any) {
          ;(isAutoFanMode = !!(autoFanMode && fanMode === autoFanMode)),
            isAutoFanMode || (fanSpeedSlider.value = String(committedFanModeIndex)),
            fanAutoButton.classList.toggle('active', isAutoFanMode),
            resetFanSlider(),
            this.options.onError?.(fanSpeedUpdateError)
        } finally {
          ;(fanSpeedSlider.disabled = false), (fanAutoButton.disabled = false)
        }
      }),
      fanAutoButton.addEventListener('click', async () => {
        if (!(!isClimateInteractive || !autoFanMode || fanAutoButton.disabled)) {
          ;(fanSpeedSlider.disabled = true), (fanAutoButton.disabled = true)
          try {
            await this.callEntityService('climate', 'set_fan_mode', climateDetailsEntityId, {
              fan_mode: autoFanMode,
            }),
              (isAutoFanMode = true),
              (fanMode = autoFanMode),
              fanAutoButton.classList.add('active'),
              resetFanSlider()
          } catch (fanSpeedCommitError: any) {
            this.options.onError?.(fanSpeedCommitError)
          } finally {
            ;(fanSpeedSlider.disabled = manualFanModes.length === 0), (fanAutoButton.disabled = false)
          }
        }
      })
    const fanSliderLegend = domElement(document, 'span', 'hb-climate-fan-slider-legend')
    const fanSliderMinLabel = domElement(document, 'small', null, fanModeDisplayLabel(0))
    const fanSliderMaxLabel = document.createElement('small')
    ;(fanSliderMaxLabel.textContent = fanModeDisplayLabel(manualFanModes.length - 1)),
      fanSliderLegend.append(fanSliderMinLabel, fanSliderMaxLabel),
      resetFanSlider(),
      fanSliderSection.append(fanSliderHeading, fanSpeedSlider, fanSliderLegend),
      climateDetailsPanel.append(fanSliderSection)
  }
  let fanCapabilitiesListener: any = null
  if (climateEntityDomain === 'fan' && climateNormalizedCapabilities.supportsFanPercentage) {
    const fanPercentageSection = domElement(document, 'section', 'hb-climate-fan-slider')
    const fanPercentageHeading = domElement(document, 'span', 'hb-climate-fan-slider-heading')
    const fanPercentageIcon = createUiIconSlot(document, 'fan')
    const fanPercentageLabel = domElement(document, 'strong', null, '风速')
    const fanPercentageBadge = document.createElement('output')
    let fanSpeedPercent = Math.max(0, Math.min(100, climateNormalizedCapabilities.fanPercentage))
    const fanPercentageSlider = document.createElement('input')
    ;(fanPercentageSlider.type = 'range'),
      fanPercentageSlider.classList.add('hb-range'),
      (fanPercentageSlider.min = '0'),
      (fanPercentageSlider.max = '100'),
      (fanPercentageSlider.step = String(climateNormalizedCapabilities.fanPercentageStep)),
      (fanPercentageSlider.value = String(fanSpeedPercent))
    const syncFanPercentage = () => {
      const fanPercentageValue = Math.max(0, Math.min(100, Number(fanPercentageSlider.value) || 0))
      ;(fanPercentageBadge.textContent = Math.round(fanPercentageValue) + '%'),
        fanPercentageSlider.style.setProperty('--hb-climate-fan-progress', fanPercentageValue + '%'),
        syncHtmlRangeProgress(fanPercentageSlider)
    }
    ;(fanCapabilitiesListener = (capabilitiesPayload: any) => {
      const fanPercentage = normalizeClimateCapabilities(capabilitiesPayload).fanPercentage
      fanPercentage !== null &&
        ((fanSpeedPercent = Math.max(0, Math.min(100, fanPercentage))),
        (fanPercentageSlider.value = String(fanSpeedPercent)),
        syncFanPercentage())
    }),
      fanPercentageSlider.addEventListener('input', syncFanPercentage),
      fanPercentageSlider.addEventListener('change', async () => {
        if (!isClimateInteractive || fanPercentageSlider.disabled) return
        const normalizedFanPercentage = Math.max(0, Math.min(100, Number(fanPercentageSlider.value) || 0))
        fanPercentageSlider.disabled = true
        try {
          await this.callEntityService('fan', 'set_percentage', climateDetailsEntityId, {
            percentage: normalizedFanPercentage,
          }),
            (fanSpeedPercent = normalizedFanPercentage),
            (climateDetailsSnapshot = {
              ...(climateDetailsSnapshot || {}),
              state: normalizedFanPercentage > 0 ? 'on' : 'off',
              attributes: {
                ...(climateDetailsSnapshot?.attributes || {}),
                percentage: normalizedFanPercentage,
              },
            }),
            syncClimateDetails(),
            onClimatePowerChange?.(normalizedFanPercentage > 0)
        } catch (fanPercentageError: any) {
          ;(fanPercentageSlider.value = String(fanSpeedPercent)),
            syncFanPercentage(),
            this.options.onError?.(fanPercentageError)
        } finally {
          fanPercentageSlider.disabled = false
        }
      })
    const fanPercentageLegend = domElement(document, 'span', 'hb-climate-fan-slider-legend')
    const fanPercentageOffLabel = domElement(document, 'small', null, '关闭')
    const fanPercentageMaxLabel = document.createElement('small')
    ;(fanPercentageMaxLabel.textContent = '最大'),
      fanPercentageLegend.append(fanPercentageOffLabel, fanPercentageMaxLabel),
      fanPercentageHeading.append(fanPercentageIcon, fanPercentageLabel, fanPercentageBadge),
      syncFanPercentage(),
      fanPercentageSection.append(fanPercentageHeading, fanPercentageSlider, fanPercentageLegend),
      climateDetailsPanel.append(fanPercentageSection)
  }
  const swingModeLabels = Object.fromEntries(
    climateNormalizedCapabilities.swingModes.map((swingMode) => [
      swingMode,
      climateSwingModeLabel(swingMode, 'vertical', climateModeOptionLabels),
    ]),
  )
  createClimateDetailsGroup({
    label: climateNormalizedCapabilities.horizontalSwingModes.length ? '纵向摆风' : '摆风',
    values: climateNormalizedCapabilities.swingModes,
    current: climateAttributes.swing_mode,
    service: 'set_swing_mode',
    dataKey: 'swing_mode',
    labels: swingModeLabels,
    icons: {
      off: 'minus',
      vertical: 'arrow-up-down',
      horizontal: 'arrow-left-right',
      both: 'arrow-expand-all',
    },
    className: 'compact-options',
    presentation: climateOptionPresentation(climateNormalizedCapabilities.swingModes, swingModeLabels, {
      inlineIcon: true,
    }),
  })
  const horizontalSwingLabels = Object.fromEntries(
    climateNormalizedCapabilities.horizontalSwingModes.map((horizontalSwingMode) => [
      horizontalSwingMode,
      climateSwingModeLabel(horizontalSwingMode, 'horizontal', climateModeOptionLabels),
    ]),
  )
  createClimateDetailsGroup({
    label: '水平摆风',
    values: climateNormalizedCapabilities.horizontalSwingModes,
    current: climateAttributes.swing_horizontal_mode,
    service: 'set_swing_horizontal_mode',
    dataKey: 'swing_horizontal_mode',
    labels: horizontalSwingLabels,
    className: 'compact-options',
    presentation: climateOptionPresentation(climateNormalizedCapabilities.horizontalSwingModes, horizontalSwingLabels, {
      inlineIcon: true,
    }),
  })
  const presetModeLabels = Object.fromEntries(
      climateNormalizedCapabilities.presetModes.map((presetMode) => [
        presetMode,
        climateModeLabel(presetMode, climateStructureType, climateModeOptionLabels),
      ]),
    ),
    presetModeIcons = Object.fromEntries(
      climateNormalizedCapabilities.presetModes.map((presetIconMode) => [
        presetIconMode,
        climateModeIcon(presetIconMode, climateStructureType),
      ]),
    )
  createClimateDetailsGroup({
    label: '预设模式',
    values: climateNormalizedCapabilities.presetModes,
    current: climateAttributes.preset_mode,
    service: 'set_preset_mode',
    dataKey: 'preset_mode',
    labels: presetModeLabels,
    icons: presetModeIcons,
    className: 'compact-options',
    domain: climateEntityDomain === 'fan' ? 'fan' : 'climate',
    presentation: climateOptionPresentation(climateNormalizedCapabilities.presetModes, presetModeLabels, {
      inlineIcon: true,
    }),
  })
  let climateStateListener: any = null
  if (!climateDetailsPanel.childElementCount) {
    const climateLoadingSection = domElement(document, 'section', 'hb-climate-details-loading')
    const climateLoadingIcon = document.createElement('i')
    climateLoadingIcon.setAttribute('aria-hidden', 'true')
    const climateLoadingLabel = document.createElement('strong'),
      climateLoadingHint = document.createElement('span')
    ;(climateStateListener = (climateLoadingStatePayload: any) => {
      const loadingStateText = String(climateLoadingStatePayload?.state || '')
          .trim()
          .toLowerCase(),
        isClimateLoading = !climateLoadingStatePayload || !loadingStateText || loadingStateText === 'unknown',
        isClimateUnavailable = loadingStateText === 'unavailable'
      climateLoadingSection.classList.toggle('is-loading', isClimateLoading),
        climateLoadingSection.classList.toggle('is-unavailable', isClimateUnavailable),
        (climateLoadingLabel.textContent = isClimateLoading
          ? '—'
          : isClimateUnavailable
            ? '设备当前不可用'
            : '暂无可用控制数据'),
        (climateLoadingHint.textContent =
          isClimateLoading || isClimateUnavailable ? '' : '请检查该实体在 Home Assistant 中提供的控制能力')
    }),
      climateStateListener(climateState),
      climateLoadingSection.append(climateLoadingIcon, climateLoadingLabel, climateLoadingHint),
      climateDetailsPanel.append(climateLoadingSection)
  }
  return (
    (climateDetailsPanel.syncClimateGrid = () => {
      const thermostatChildren = Array.from(climateDetailsPanel.querySelectorAll<HTMLElement>(':scope > *')),
        thermostatElement = thermostatChildren.find((thermostatCandidateElement) =>
          thermostatCandidateElement.classList.contains('hb-climate-thermostat'),
        )
      if (!thermostatElement) return
      const waterHeaterElement = thermostatChildren.find((waterHeaterCandidateElement) =>
          waterHeaterCandidateElement.classList.contains('is-water-heater'),
        ),
        remainingControlCount = thermostatChildren.filter(
          (controlElement) => controlElement !== thermostatElement && controlElement !== waterHeaterElement,
        ).length
      ;(thermostatElement.style.gridRow = '1 / span ' + Math.max(1, remainingControlCount)),
        waterHeaterElement && (waterHeaterElement.style.gridRow = '1 / span ' + Math.max(1, remainingControlCount))
    }),
    climateDetailsPanel.syncClimateGrid(),
    (climateDetailsPanel.syncClimateState = (climateStateSnapshot) => {
      if (!climateStateSnapshot) return
      ;(climateDetailsSnapshot = climateStateSnapshot),
        climateStateListener?.(climateStateSnapshot),
        fanCapabilitiesListener?.(climateStateSnapshot)
      const snapshotTargetTemperature = normalizeClimateCapabilities(climateStateSnapshot).targetTemperature,
        reconciledTemperature = reconcileClimateTargetTemperature(
          previousTemperature,
          snapshotTargetTemperature,
          temperatureCommitTimer,
          temperatureStep,
        )
      ;(temperatureCommitTimer === null || reconciledTemperature.confirmed) &&
        (previousTemperature = reconciledTemperature.temperature),
        (targetTemperatureValue = previousTemperature),
        snapshotTargetTemperature !== null &&
          (temperatureCommitTimer === null || reconciledTemperature.confirmed) &&
          (committedTemperature = snapshotTargetTemperature),
        temperatureCommitTimer !== null &&
          reconciledTemperature.confirmed &&
          (isWaterHeater ? applyLocalTemperature() : applyCommittedTemperature()),
        commitClimateChange()
    }),
    (climateDetailsPanel.cleanupClimateDetails = () => {
      window.clearTimeout(stepTimerId),
        (stepTimerId = null),
        (pendingTemperatures.length = 0),
        (activePendingTemperature = null),
        applyCommittedTemperature()
    }),
    syncClimateDetails(),
    climateDetailsPanel
  )
}

export function createCoverDetailsControls(
  this: PanelRenderer,
  coverDetailsEntityId: any,
  coverStateObject: any,
  {
    interactive: isCoverInteractive = true,
    dream: isTilt = false,
    airer: isAirer = false,
    tilt: isTiltMode = false,
    motorReversed: isMotorReversed = false,
    positionState: positionStateOption = null,
    positionCommandEntityId: coverCommandEntityId = '',
    positionCommandState: positionCommandStateOption = null,
    motorState: motorStateOption = null,
    airerActionEntityIds: airerActionEntityIds = {},
    positionCalibration: positionCalibration = {},
    onVisualChange: onCoverVisualChange = null,
    onCurtainPositionChange: onCurtainPositionChange = null,
  }: any = {},
): ComponentControllerElement {
  const coverControlsPanel: ComponentControllerElement = document.createElement('section')
  ;(coverControlsPanel.className = 'hb-cover-details-controls'), (coverControlsPanel.inert = !isCoverInteractive)
  const positionRow = createCoverPositionRow(
    isTilt ? '叶片角度' : isAirer ? '晾杆高度' : '开合位置',
    isTilt ? ['0 · 一侧闭合', '50 · 90°打开', '100 · 反向闭合'] : isAirer ? ['下降', '升起'] : ['关闭', '打开'],
  )
  const coverPositionField = positionRow.root
  const coverPositionOutputElement = positionRow.output
  const coverPositionSlider = positionRow.slider
  const coverDefaultLegend = isTilt
    ? ['0 · 一侧闭合', '50 · 90°打开', '100 · 反向闭合']
    : isAirer
      ? ['下降', '升起']
      : ['关闭', '打开']
  const coverActionsRow = domElement(document, 'div', 'hb-cover-details-actions')
  const coverNativeTiltControls = createNativeCoverTiltControls(async (tiltService, tiltData) => {
    const restoreCoverTiltFeedback = this.captureDeviceFeedback()
    try {
      await this.callEntityService('cover', tiltService, coverDetailsEntityId, tiltData)
    } catch (tiltControlError: any) {
      restoreCoverTiltFeedback()
      this.options.onError?.(tiltControlError)
    }
  })
  coverNativeTiltControls.root.hidden = true
  const openCoverService = 'open_cover',
    stopCoverService = 'stop_cover',
    closeCoverService = 'close_cover',
    normalizedOpenService = isMotorReversed ? openCoverService : closeCoverService,
    normalizedCloseService = isMotorReversed ? closeCoverService : openCoverService
  let isCurtainRetractedState = dreamCurtainIsRetracted(coverStateObject?.state, isMotorReversed)
  const coverActionEntries = (
    isTilt
      ? [
          {
            label: '关闭',
            icon: '←',
            service: normalizedOpenService,
            curtainRetracted: false,
          },
          {
            label: '暂停',
            icon: 'Ⅱ',
            service: stopCoverService,
          },
          {
            label: '开启',
            icon: '→',
            service: normalizedCloseService,
            curtainRetracted: true,
          },
        ]
      : isAirer
        ? [
            {
              label: '下降',
              icon: '↓',
              service: normalizedOpenService,
              action: 'down',
            },
            {
              label: '暂停',
              icon: 'Ⅱ',
              service: stopCoverService,
              action: 'pause',
            },
            {
              label: '升起',
              icon: '↑',
              service: normalizedCloseService,
              action: 'up',
            },
          ]
        : [
            {
              label: '关闭',
              icon: '←',
              service: normalizedOpenService,
            },
            {
              label: '暂停',
              icon: 'Ⅱ',
              service: stopCoverService,
            },
            {
              label: '打开',
              icon: '→',
              service: normalizedCloseService,
            },
          ]
  ).map((coverAction: any) => {
    const coverActionButton = document.createElement('button')
    ;(coverActionButton.type = 'button'), (coverActionButton.dataset.coverAction = coverAction.service)
    const coverActionIcon = document.createElement('i')
    ;(coverActionIcon.textContent = coverAction.icon), coverActionIcon.setAttribute('aria-hidden', 'true')
    const coverActionLabel = document.createElement('strong')
    return (
      (coverActionLabel.textContent = coverAction.label),
      coverActionButton.append(coverActionIcon, coverActionLabel),
      coverActionButton.addEventListener('click', async () => {
        if (coverActionButton.disabled || !isCoverInteractive || coverActionButton.classList.contains('is-pending'))
          return
        {
          isTilt &&
            typeof coverAction.curtainRetracted == 'boolean' &&
            coverControlsPanel.beginDreamCurtainMotion?.(coverAction.curtainRetracted),
            !isTilt && coverAction.service === normalizedCloseService
              ? coverControlsPanel.beginCoverMotion?.(100, 'opening')
              : !isTilt && coverAction.service === normalizedOpenService
                ? coverControlsPanel.beginCoverMotion?.(0, 'closing')
                : coverControlsPanel.stopCoverMotion?.(),
            coverActionButton.classList.add('is-pending')
          try {
            const airerActionEntityId =
              isAirer && coverAction.action ? (airerActionEntityIds as any)[coverAction.action] : ''
            if (isAirer && coverCommandEntityId && ['up', 'down'].includes(coverAction.action)) {
              const airerMoveTargetPosition = coverAction.action === 'up' ? 100 : 0,
                airerMovePosition = airerDevicePositionImpl(airerMoveTargetPosition, positionCalibration)
              await this.callEntityService('number', 'set_value', coverCommandEntityId, {
                value: airerMovePosition,
              })
            } else
              isAirer && coverAction.action === 'pause'
                ? await this.callEntityService('cover', stopCoverService, coverDetailsEntityId)
                : airerActionEntityId
                  ? await this.callEntityService('button', 'press', airerActionEntityId)
                  : await this.callEntityService('cover', coverAction.service, coverDetailsEntityId)
          } catch (coverActionError: any) {
            coverControlsPanel.cancelDreamCurtainMotion?.(),
              coverControlsPanel.cancelCoverMotion?.(),
              coverControlsPanel.syncCoverState?.(coverStateObject),
              this.options.onError?.(coverActionError)
          } finally {
            coverActionButton.classList.remove('is-pending')
          }
        }
      }),
      coverActionsRow.append(coverActionButton),
      { button: coverActionButton, definition: coverAction }
    )
  })
  let coverPositionStateSnapshot = positionStateOption,
    coverPositionCommandSnapshot = positionCommandStateOption,
    coverMotorStateSnapshot = motorStateOption
  const syncCoverDerivedState = () => {
    isAirer &&
      learnAirerPositionCalibration(
        positionCalibration,
        coverPositionStateSnapshot?.state,
        coverPositionCommandSnapshot?.state,
        coverMotorStateSnapshot?.state,
      )
  }
  syncCoverDerivedState()
  let coverStateText = String(coverStateObject?.state || ''),
    currentTiltControlMode = isTiltMode
  const reversedCoverAxis = isMotorReversed && !isAirer && !isTilt && !isTiltMode
  const coverStateAvailable = (positionSourceState: any) => {
    const source = reportedCoverState(positionSourceState)
    return source?.available !== false && ['open', 'closed', 'opening', 'closing'].includes(String(source?.state || ''))
  }
  const reverseAxisValue = (value: number) => (reversedCoverAxis ? 100 - value : value)
  const resolveCoverPosition = (positionSourceState: any) => {
    const source = reportedCoverState(positionSourceState)
    if (!coverStateAvailable(source)) return null
    const computedCoverPosition = isAirer
      ? airerReportedPosition(coverPositionStateSnapshot, source, positionCalibration)
      : reportedCoverPosition(source?.attributes?.[isTiltMode ? 'current_tilt_position' : 'current_position'])
    if (computedCoverPosition !== null) {
      const clampedPosition = Math.max(0, Math.min(100, computedCoverPosition))
      return isAirer
        ? airerPresentationPositionForState(
            clampedPosition,
            coverStateText || source?.state,
            positionCalibration,
            isMotorReversed,
          )
        : reverseAxisValue(clampedPosition)
    }
    return !isTilt && !isTiltMode && source?.state === 'closed' ? reverseAxisValue(0) : null
  }
  let primaryCoverState = coverStateObject,
    resolvedCoverPosition = resolveCoverPosition(coverStateObject),
    displayCoverPosition = resolvedCoverPosition,
    isCoverMotionActive = false,
    coverHandleIndex = 0,
    coverCorrectionTimeout: number | null = null,
    coverMotionState: any = null,
    airerHoldPosition: any = null,
    airerHoldExpiryMs = 0,
    isCoverSliderCommitPending = false,
    dreamCurtainTarget: any = null,
    // 下三个缓存记录「上一次真正写进 DOM / classList 的值」，逐帧调用时用来跳过重复写入
    appliedCoverSliderText = '',
    appliedCoverPercentText = '',
    appliedCoverActionPhase = '',
    lastCoverTiltEndpoints: any = undefined
  const clearCoverMotionTimers = () => {
      window.cancelAnimationFrame(coverHandleIndex),
        (coverHandleIndex = 0),
        coverCorrectionTimeout !== null && window.clearTimeout(coverCorrectionTimeout),
        (coverCorrectionTimeout = null)
    },
    coverStateTimestamp = (state: any) => Date.parse(state?.updatedAt ?? state?.last_updated ?? ''),
    // 按钮 is-active 只取决于动作相位（opening / closing），与位置无关。开合动画期间 updateCoverPosition 每帧调一次，改前每帧都要对三个按钮各做一遍 classList.toggle。
    syncCoverActionActivePhase = (coverMotionPhase: string) => {
      if (coverMotionPhase === appliedCoverActionPhase) return
      appliedCoverActionPhase = coverMotionPhase
      const activeCoverService =
        coverMotionPhase === 'opening' ? openCoverService : coverMotionPhase === 'closing' ? closeCoverService : ''
      for (const { button: coverActionButtonElement } of coverActionEntries)
        coverActionButtonElement.classList.toggle(
          'is-active',
          coverActionButtonElement.dataset.coverAction === activeCoverService,
        )
    },
    updateCoverPosition = (nextCoverPosition: any, coverMotionPhase = '') => {
      displayCoverPosition =
        nextCoverPosition === null ? null : Math.max(0, Math.min(100, Number(nextCoverPosition) || 0))
      const coverSliderText = String(displayCoverPosition ?? 0),
        coverPercentText = displayCoverPosition === null ? '位置未知' : Math.round(displayCoverPosition) + '%'
      // 滑块与轨道进度必须跟手（逐帧写），但写同一个值是纯浪费：起手那帧位置就等于起点，且设备状态推送触发的 syncCoverDetails 里位置多数时候根本没变。
      if (coverSliderText !== appliedCoverSliderText) {
        appliedCoverSliderText = coverSliderText
        coverPositionSlider.value = coverSliderText
        applyRangeProgressCss(coverPositionSlider, (displayCoverPosition ?? 0) + '%')
        coverPositionSlider.style.setProperty('--hb-cover-position-progress', `${displayCoverPosition ?? 0}%`)
      }
      // 百分比文案是取整后的整数，1% 以内的位移不该重写文本节点
      if (coverPercentText !== appliedCoverPercentText) {
        appliedCoverPercentText = coverPercentText
        coverPositionOutputElement.textContent = coverPercentText
      }
      syncCoverActionActivePhase(coverMotionPhase)
      // 仍然逐帧回调：details.ts:1498 的 onVisualChange 用 position 驱动 3D 开合动画与实时位置文案，把它降到「相位变化」会直接变成动画卡顿；这里只去掉无变化的重复 DOM 写入。
      onCoverVisualChange?.({
        position: displayCoverPosition,
        state: coverMotionPhase,
        tiltEndpoints: lastCoverTiltEndpoints,
      })
    }
  ;(coverControlsPanel.setDreamCurtainRetracted = (retractedState, isCurtainMoving = false) => {
    isTilt &&
      ((isCurtainRetractedState = !!retractedState),
      onCurtainPositionChange?.({
        retracted: isCurtainRetractedState,
        moving: !!isCurtainMoving,
      }))
  }),
    (coverControlsPanel.isDreamCurtainRetracted = () => isCurtainRetractedState),
    (coverControlsPanel.beginDreamCurtainMotion = (curtainRetractedValue) => {
      isTilt &&
        ((dreamCurtainTarget = {
          target: !!curtainRetractedValue,
          expiresAt: Date.now() + 10000,
        }),
        coverControlsPanel.setDreamCurtainRetracted?.(dreamCurtainTarget.target, true))
    }),
    (coverControlsPanel.cancelDreamCurtainMotion = () => {
      dreamCurtainTarget = null
    }),
    (coverControlsPanel.beginCoverMotion = (targetCoverPosition, coverMotionPhaseName) => {
      clearCoverMotionTimers(), (airerHoldPosition = null), (airerHoldExpiryMs = 0)
      if (displayCoverPosition === null) {
        coverMotionState = null
        return
      }
      const motionStartPosition = displayCoverPosition,
        motionTargetPosition = Math.max(0, Math.min(100, Number(targetCoverPosition) || 0))
      coverMotionState = {
        direction: motionTargetPosition >= motionStartPosition ? 1 : -1,
        target: motionTargetPosition,
        state: coverMotionPhaseName,
        initialPosition: motionStartPosition,
        initialTime: coverStateTimestamp(primaryCoverState),
        lastServerPosition: motionStartPosition,
        sawMotorRunning: false,
        observedTravel: false,
        completed: false,
        correction: null,
        ignoreStaleUntil: Date.now() + 4000,
        expiresAt: Date.now() + (isAirer ? 120000 : 10000),
      }
      const motionStateRecord = coverMotionState,
        motionStartTimeMs = performance.now(),
        motionDurationMs = Math.max(900, Math.abs(motionTargetPosition - motionStartPosition) * 28),
        motionFrame = (motionTimestamp: any) => {
          if (coverMotionState !== motionStateRecord) return
          const motionProgress = Math.min(1, (motionTimestamp - motionStartTimeMs) / motionDurationMs),
            motionEasing = 1 - (1 - motionProgress) ** 3
          updateCoverPosition(
            motionStartPosition + (motionTargetPosition - motionStartPosition) * motionEasing,
            coverMotionPhaseName,
          ),
            motionProgress < 1
              ? (coverHandleIndex = window.requestAnimationFrame(motionFrame))
              : ((coverHandleIndex = 0),
                !isAirer &&
                  !isTilt &&
                  motionStartPosition !== motionTargetPosition &&
                  ((motionStateRecord.completed = true), (coverPositionOutputElement.textContent = '未确认')))
        }
      updateCoverPosition(motionStartPosition, coverMotionPhaseName),
        (coverHandleIndex = window.requestAnimationFrame(motionFrame))
    }),
    (coverControlsPanel.stopCoverMotion = () => {
      clearCoverMotionTimers(), (coverMotionState = null), updateCoverPosition(displayCoverPosition, '')
    }),
    (coverControlsPanel.cancelCoverMotion = () => {
      clearCoverMotionTimers(), (coverMotionState = null)
    }),
    (coverControlsPanel.holdCoverPosition = (holdCoverPosition) => {
      clearCoverMotionTimers(), (airerHoldPosition = null), (airerHoldExpiryMs = 0)
      const holdTargetPosition = Math.max(0, Math.min(100, Number(holdCoverPosition) || 0)),
        holdInitialPosition = resolvedCoverPosition ?? 0,
        holdDirection = holdTargetPosition >= holdInitialPosition ? 1 : -1,
        holdMotionPhase =
          isTilt || Math.abs(holdTargetPosition - holdInitialPosition) < 0.5
            ? ''
            : holdDirection > 0
              ? 'opening'
              : 'closing'
      ;(coverMotionState = {
        direction: holdDirection,
        target: holdTargetPosition,
        state: holdMotionPhase,
        initialPosition: holdInitialPosition,
        initialTime: coverStateTimestamp(primaryCoverState),
        lastServerPosition: holdInitialPosition,
        sawMotorRunning: false,
        observedTravel: false,
        completed: true,
        correction: null,
        ignoreStaleUntil: Date.now() + 4000,
        expiresAt: Date.now() + (isAirer ? 120000 : 10000),
      }),
        updateCoverPosition(holdTargetPosition, holdMotionPhase)
    })
  /** 窗帘轨道极值回弹校正：乐观动画已结束但设备仍报初始/反向极值开度时，延后执行 railCorrection 曲线并覆盖旧的位置反馈。 */
  const handleCoverCorrection = (motionState: any, serverPosition: number | null, serverPhase: string) => {
    if (
      !motionState.completed ||
      serverPosition === null ||
      coverPositionReachedTarget(serverPosition, motionState.target, motionState.direction) ||
      serverPhase === (motionState.direction > 0 ? 'closing' : 'opening')
    )
      return false
    const atEndpoint = serverPhase === 'open' || serverPhase === 'closed',
      unchangedSinceCommand =
        serverPosition === motionState.initialPosition &&
        !(coverStateTimestamp(primaryCoverState) > motionState.initialTime)
    if (!atEndpoint || unchangedSinceCommand || primaryCoverState?.attributes?.assumed_state === true) {
      if (motionState.correction) {
        clearCoverMotionTimers()
        motionState.correction = null
        updateCoverPosition(motionState.target, motionState.state)
      }
      coverPositionOutputElement.textContent = '未确认'
      return true
    }
    const nowMs = Date.now(),
      nextCorrection = railCorrection(
        motionState.correction,
        displayCoverPosition ?? motionState.target,
        serverPosition,
        motionState.initialPosition,
        nowMs,
        motionState.expiresAt,
      )
    if (motionState.correction === nextCorrection) return true
    clearCoverMotionTimers()
    motionState.correction = nextCorrection
    coverCorrectionTimeout = window.setTimeout(
      () => {
        coverCorrectionTimeout = null
        if (coverMotionState !== motionState || motionState.correction !== nextCorrection) return
        const curve = { ...nextCorrection, start: performance.now() },
          correctionFrame = (timestamp: number) => {
            if (coverMotionState !== motionState || motionState.correction !== nextCorrection) return
            updateCoverPosition(motionPosition(curve, timestamp), serverPhase)
            if (timestamp < curve.start + curve.duration)
              coverHandleIndex = window.requestAnimationFrame(correctionFrame)
            else coverControlsPanel.cancelCoverMotion?.()
          }
        coverHandleIndex = window.requestAnimationFrame(correctionFrame)
      },
      Math.max(0, nextCorrection.start - nowMs),
    )
    return true
  }

  const syncCoverDetails = (primaryStateSource: any, { primary: shouldUpdatePrimary = false } = {}) => {
    shouldUpdatePrimary &&
      ((primaryCoverState = primaryStateSource || primaryCoverState),
      (coverStateText = String(primaryStateSource?.state || coverStateText))),
      airerHoldPosition !== null &&
        Date.now() >= airerHoldExpiryMs &&
        ((airerHoldPosition = null), (airerHoldExpiryMs = 0))
    const currentServerPosition =
      isAirer && airerHoldPosition !== null ? airerHoldPosition : resolveCoverPosition(primaryStateSource)
    resolvedCoverPosition = currentServerPosition
    const reportedSourceState = reportedCoverState(primaryStateSource)
    const serverStateText = String(reportedSourceState?.state || '')
    const coverAttributes = reportedSourceState?.attributes || {}
    const coverAvailable = coverStateAvailable(reportedSourceState)
    const coverHasTiltFeedback = hasNativeCoverTilt(coverAttributes)
    const coverEffectiveTiltMode = isTiltMode || coverHasTiltFeedback
    currentTiltControlMode = coverEffectiveTiltMode
    const coverNativeTilt = !isAirer && !isTilt && coverHasTiltFeedback
    const coverPositionService = coverEffectiveTiltMode ? 'set_cover_tilt_position' : 'set_cover_position'
    const coverPositionControlSupported =
      (isAirer && !!coverCommandEntityId) || coverSupportsService(coverAttributes, coverPositionService)
    const dreamBladesPermitted =
      !isTilt || dreamBladesAllowed(reportedSourceState, coverHasTiltFeedback, isMotorReversed)
    coverPositionSlider.disabled =
      !isCoverInteractive ||
      isCoverSliderCommitPending ||
      !coverAvailable ||
      !dreamBladesPermitted ||
      !coverPositionControlSupported
    if (coverPositionSlider.disabled) {
      clearCoverMotionTimers()
      coverMotionState = null
    }
    for (const { button: actionButton, definition: actionDefinition } of coverActionEntries) {
      const airerActionSupported =
        isAirer &&
        ((!!actionDefinition.action && !!(airerActionEntityIds as any)[actionDefinition.action]) ||
          (!!coverCommandEntityId && ['up', 'down'].includes(actionDefinition.action)))
      actionButton.disabled =
        !isCoverInteractive ||
        !coverAvailable ||
        !(airerActionSupported || coverSupportsService(coverAttributes, actionDefinition.service))
      actionButton.classList.toggle('is-disabled', actionButton.disabled)
    }
    coverControlsPanel.classList.toggle('has-native-tilt', coverNativeTilt)
    coverNativeTiltControls.sync(reportedSourceState, coverNativeTilt, coverAvailable, isCoverInteractive)
    if (coverNativeTilt) {
      coverActionsRow.hidden = !coverActionEntries.some(({ definition: actionDefinition }) =>
        isAirer
          ? (!!actionDefinition.action && !!(airerActionEntityIds as any)[actionDefinition.action]) ||
            (!!coverCommandEntityId && ['up', 'down'].includes(actionDefinition.action))
          : coverSupportsService(coverAttributes, actionDefinition.service),
      )
      coverPositionField.hidden =
        coverActionsRow.hidden &&
        !coverSupportsService(coverAttributes, 'set_cover_position') &&
        reportedCoverPosition(coverAttributes.current_position) === null
    } else {
      coverActionsRow.hidden = false
      coverPositionField.hidden = false
    }
    if (isTilt) {
      const dreamTiltEndpoints = coverHasTiltFeedback ? coverTiltEndpoints(coverAttributes) : undefined
      lastCoverTiltEndpoints = dreamTiltEndpoints
      positionRow.setLegend(dreamTiltEndpoints?.declared ? coverTiltLegend(dreamTiltEndpoints) : coverDefaultLegend)
    }
    if (!coverAvailable) {
      clearCoverMotionTimers()
      coverMotionState = null
      dreamCurtainTarget = null
      isCoverMotionActive = false
      isTilt && coverControlsPanel.setDreamCurtainRetracted?.(false)
      updateCoverPosition(null, 'unavailable')
      appliedCoverPercentText = '不可用'
      coverPositionOutputElement.textContent = '不可用'
      return
    }
    if (isTilt) {
      const physicalState = physicalCoverState(serverStateText, isMotorReversed),
        isAirerCurtainRetracted = dreamCurtainIsRetracted(serverStateText, isMotorReversed)
      if (dreamCurtainTarget && isAirerCurtainRetracted === dreamCurtainTarget.target) {
        const dreamCurtainTargetValue = dreamCurtainTarget.target
        ;(dreamCurtainTarget = null), coverControlsPanel.setDreamCurtainRetracted?.(dreamCurtainTargetValue, false)
      } else
        dreamCurtainTarget && Date.now() < dreamCurtainTarget.expiresAt
          ? coverControlsPanel.setDreamCurtainRetracted?.(dreamCurtainTarget.target, true)
          : ((dreamCurtainTarget = null),
            coverControlsPanel.setDreamCurtainRetracted?.(
              isAirerCurtainRetracted,
              physicalState === 'opening' || physicalState === 'closing',
            ))
    }
    if (!isCoverMotionActive) {
      if (coverMotionState) {
        if (handleCoverCorrection(coverMotionState, currentServerPosition, serverStateText)) return
        const motionNowMs = Date.now(),
          { direction: motionDirection, target: motionTarget, state: motionPhase } = coverMotionState,
          hasReachedTarget = coverPositionReachedTarget(currentServerPosition, motionTarget, motionDirection),
          isAtBoundary =
            (motionTarget <= 0.5 && serverStateText === 'closed') ||
            (motionTarget >= 99.5 && serverStateText === 'open'),
          motorNumericState = Number(coverMotorStateSnapshot?.state),
          finite7 =
            isAirer &&
            coverMotionState.sawMotorRunning &&
            Number.isFinite(motorNumericState) &&
            Math.abs(motorNumericState) < 0.5,
          oppositePhase = motionDirection > 0 ? 'closing' : 'opening'
        if (
          !isAirer &&
          !isTilt &&
          (serverStateText === oppositePhase ||
            ((serverStateText === 'open' || serverStateText === 'closed') && coverMotionState.observedTravel) ||
            motionNowMs >= coverMotionState.expiresAt)
        ) {
          clearCoverMotionTimers(),
            (coverMotionState = null),
            updateCoverPosition(currentServerPosition, serverStateText)
          return
        }
        if (
          isAirer
            ? isAtBoundary || (finite7 && hasReachedTarget)
            : hasReachedTarget || isAtBoundary || (motionTarget >= 99.5 && currentServerPosition >= 99.5)
        ) {
          clearCoverMotionTimers(),
            isAirer && ((airerHoldPosition = motionTarget), (airerHoldExpiryMs = Date.now() + 120000)),
            (coverMotionState = null),
            updateCoverPosition(motionTarget, serverStateText || (motionDirection < 0 ? 'closed' : 'open'))
          return
        }
        if (
          motionDirection < 0
            ? currentServerPosition < coverMotionState.lastServerPosition - 0.5 || serverStateText === 'closing'
            : currentServerPosition > coverMotionState.lastServerPosition + 0.5 || serverStateText === 'opening'
        ) {
          coverMotionState.observedTravel = true
          coverMotionState.lastServerPosition =
            motionDirection < 0
              ? Math.min(coverMotionState.lastServerPosition, currentServerPosition)
              : Math.max(coverMotionState.lastServerPosition, currentServerPosition)
          const pendingDisplayPosition = coverPendingDisplayPosition(
            displayCoverPosition,
            currentServerPosition,
            motionDirection,
          )
          updateCoverPosition(pendingDisplayPosition, motionPhase)
          return
        }
        if (
          motionNowMs < coverMotionState.ignoreStaleUntil ||
          (isAirer && motionNowMs < coverMotionState.expiresAt) ||
          (motionNowMs < coverMotionState.expiresAt &&
            Math.abs(currentServerPosition - coverMotionState.initialPosition) < 0.5)
        )
          return
        clearCoverMotionTimers(), (coverMotionState = null)
      } else clearCoverMotionTimers()
      updateCoverPosition(currentServerPosition, serverStateText)
    }
  }
  return (
    coverPositionSlider.addEventListener('pointerdown', () => {
      coverPositionSlider.disabled ||
        ((isCoverMotionActive = true), clearCoverMotionTimers(), (coverMotionState = null))
    }),
    coverPositionSlider.addEventListener('input', () => {
      if (coverPositionSlider.disabled) return
      ;(isCoverMotionActive = true), clearCoverMotionTimers(), (coverMotionState = null)
      const sliderPositionValue = Number(coverPositionSlider.value)
      updateCoverPosition(sliderPositionValue, isTilt ? '' : sliderPositionValue > 0 ? 'open' : 'closed')
    }),
    coverPositionSlider.addEventListener('change', async () => {
      if (
        ((isCoverMotionActive = false),
        !isCoverInteractive || isCoverSliderCommitPending || coverPositionSlider.disabled)
      )
        return
      const sliderTargetValue = Number(coverPositionSlider.value),
        airerDevicePosition = airerDevicePositionImpl(sliderTargetValue, positionCalibration)
      isCoverSliderCommitPending = true
      coverPositionSlider.disabled = true
      coverControlsPanel.setAttribute('aria-busy', 'true')
      coverControlsPanel.holdCoverPosition!(sliderTargetValue)
      try {
        isAirer && coverCommandEntityId
          ? await this.callEntityService('number', 'set_value', coverCommandEntityId, {
              value: airerDevicePosition,
            })
          : await this.callEntityService(
              'cover',
              currentTiltControlMode ? 'set_cover_tilt_position' : 'set_cover_position',
              coverDetailsEntityId,
              {
                [currentTiltControlMode ? 'tilt_position' : 'position']: sliderTargetValue,
              },
            )
      } catch (coverSyncError: any) {
        coverControlsPanel.cancelCoverMotion!(),
          syncCoverDetails(primaryCoverState),
          this.options.onError?.(coverSyncError)
      } finally {
        isCoverSliderCommitPending = false
        coverControlsPanel.removeAttribute('aria-busy')
        syncCoverDetails(primaryCoverState)
      }
    }),
    coverPositionSlider.addEventListener('pointercancel', () => {
      ;(isCoverMotionActive = false), syncCoverDetails(primaryCoverState)
    }),
    coverControlsPanel.append(coverPositionField, coverNativeTiltControls.root, coverActionsRow),
    (coverControlsPanel.syncCoverState = (coverStateSourceArg) =>
      syncCoverDetails(coverStateSourceArg, {
        primary: true,
      })),
    (coverControlsPanel.syncCoverPositionState = (coverPositionStateArg) => {
      ;(coverPositionStateSnapshot = coverPositionStateArg || coverPositionStateSnapshot),
        syncCoverDerivedState(),
        syncCoverDetails(primaryCoverState)
    }),
    (coverControlsPanel.syncCoverPositionCommandState = (coverPositionCommandArg) => {
      ;(coverPositionCommandSnapshot = coverPositionCommandArg || coverPositionCommandSnapshot),
        syncCoverDerivedState(),
        syncCoverDetails(primaryCoverState)
    }),
    (coverControlsPanel.syncAirerMotorState = (coverMotorStateArg) => {
      coverMotorStateSnapshot = coverMotorStateArg || coverMotorStateSnapshot
      const motorStateNumber = Number(coverMotorStateSnapshot?.state)
      coverMotionState &&
        Number.isFinite(motorStateNumber) &&
        Math.abs(motorStateNumber) >= 0.5 &&
        (coverMotionState.sawMotorRunning = true),
        syncCoverDerivedState(),
        syncCoverDetails(primaryCoverState)
    }),
    (coverControlsPanel.cleanupCoverDetails = () => {
      clearCoverMotionTimers(),
        (coverMotionState = null),
        (dreamCurtainTarget = null),
        (isCoverMotionActive = false),
        coverNativeTiltControls.root.remove()
    }),
    syncCoverDetails(coverStateObject, {
      primary: true,
    }),
    coverControlsPanel
  )
}

export function createLightDetailsControls(
  this: PanelRenderer,
  lightEntityId: any,
  lightState: any,
  {
    interactive: isLightInteractive = true,
    onTurnOn: onLightTurnOn = null,
    onVisualChange: onLightVisualChange = null,
  }: any = {},
): ComponentControllerElement {
  const lightStateAttributes = lightState?.attributes || {},
    isLightEntity = lightEntityId.startsWith('light.'),
    hasColorPicker = isLightEntity && lightSupportsColor(lightStateAttributes),
    { brightness: supportsBrightness, colorTemperature: supportsColorTemperature } = lightRealtimeCapabilities(
      lightEntityId,
      lightState,
    ),
    supportsColorTemperatureControl = supportsColorTemperature,
    lightDetailsControlsElement: ComponentControllerElement = document.createElement('section')
  ;(lightDetailsControlsElement.className = 'hb-light-details-controls'),
    lightDetailsControlsElement.classList.toggle('has-color-picker', hasColorPicker),
    (lightDetailsControlsElement.inert = !isLightInteractive)
  const sliderByPayloadKey = new Map(),
    lightControlModes = lightControlModesImpl(lightStateAttributes)
  let currentLightMode = lightControlMode(lightStateAttributes.color_mode, lightControlModes)
  const lightModeSelect = document.createElement('select')
  ;(lightModeSelect.className = 'hb-light-mode'),
    lightModeSelect.setAttribute('aria-label', '灯光模式'),
    (lightModeSelect.hidden = lightControlModes.length < 2)
  for (const lightModeOption of lightControlModes) {
    const lightModeOptionElement = document.createElement('option')
    ;(lightModeOptionElement.value = lightModeOption),
      (lightModeOptionElement.textContent = {
        color: '彩光',
        temperature: '色温',
        white: '白光',
      }[lightModeOption]!),
      lightModeSelect.append(lightModeOptionElement)
  }
  const applyLightMode = (nextLightMode: any) => {
    ;(currentLightMode = nextLightMode),
      (lightModeSelect.value = nextLightMode),
      lightColorPickerPanel && (lightColorPickerPanel.hidden = nextLightMode !== 'color')
    const temperatureSlider = sliderByPayloadKey.get('color_temp_kelvin')
    temperatureSlider && (temperatureSlider.root.hidden = nextLightMode !== 'temperature'),
      lightDetailsControlsElement.classList.toggle('has-color-picker', hasColorPicker && nextLightMode === 'color')
  }
  lightModeSelect.addEventListener('change', async () => {
    if (!isLightInteractive) return
    resyncLightDetails()
    const previousLightMode = currentLightMode
    applyLightMode(lightModeSelect.value)
    const lightTurnOnOptions =
      currentLightMode === 'white'
        ? {
            white: Math.round(Math.max(1, Math.min(255, Number(previousLightState?.attributes?.brightness) || 255))),
          }
        : currentLightMode === 'temperature'
          ? {
              color_temp_kelvin:
                Number(sliderByPayloadKey.get('color_temp_kelvin')?.input.value) || minColorTemperatureKelvin,
            }
          : lightColorServiceData(lightStateAttributes, [lightColorHs?.hue || 0, lightColorHs?.saturation || 0])
    try {
      await this.callEntityService('light', 'turn_on', lightEntityId, lightTurnOnOptions), onLightTurnOn?.()
    } catch (lightModeError: any) {
      applyLightMode(previousLightMode), this.options.onError?.(lightModeError)
    }
  })
  const syncLightSlider = ({
    label: sliderLabel,
    value: sliderInitialValue,
    minimum: sliderMinimum,
    maximum: sliderMaximum,
    step: sliderStep,
    suffix: sliderSuffix,
    dataKey: sliderPayloadKey,
    className: sliderClassName = '',
    icon: sliderIcon,
    minimumLabel: sliderMinimumLabel,
    maximumLabel: sliderMaximumLabel,
    supported: isSliderSupported = true,
  }: any) => {
    const lightSliderField = document.createElement('label')
    ;(lightSliderField.className = ('hb-light-details-slider ' + sliderClassName).trim()),
      lightSliderField.classList.toggle('is-unavailable', !isSliderSupported)
    const lightSliderHeading = domElement(document, 'span', 'hb-light-details-slider-heading')
    const lightSliderIcon = document.createElement('i')
    ;(lightSliderIcon.className = 'hb-light-details-slider-icon'),
      lightSliderIcon.setAttribute('aria-hidden', 'true'),
      lightSliderIcon.append(createUiIcon(document, sliderIcon))
    const lightSliderLabel = domElement(document, 'strong', null, sliderLabel)
    const lightSliderOutputElement = document.createElement('output'),
      clampedSliderValue = Math.max(sliderMinimum, Math.min(sliderMaximum, sliderInitialValue))
    ;(lightSliderOutputElement.textContent = '' + Math.round(clampedSliderValue) + sliderSuffix),
      lightSliderHeading.append(lightSliderIcon, lightSliderLabel, lightSliderOutputElement)
    const lightSliderInput = document.createElement('input')
    ;(lightSliderInput.type = 'range'),
      lightSliderInput.classList.add('hb-range'),
      (lightSliderInput.min = String(sliderMinimum)),
      (lightSliderInput.max = String(sliderMaximum)),
      (lightSliderInput.step = String(sliderStep)),
      (lightSliderInput.value = String(clampedSliderValue)),
      (lightSliderInput.disabled = !isSliderSupported)
    let isLightSliderCommitPending = false
    const updateSliderValue = ({ notify: shouldNotifyChange = false } = {}) => {
      const sliderValue = Number(lightSliderInput.value),
        sliderProgressPercent = Math.max(
          0,
          Math.min(100, ((sliderValue - sliderMinimum) / Math.max(1, sliderMaximum - sliderMinimum)) * 100),
        ),
        // 同时写 studio 专用变量与全局 main.css 读取的 --progress-pct：未排除的 range 会吃到 main.css 默认 50%，造成「读数 25%、蓝条却停在一半」。
        progressCss = sliderProgressPercent + '%'
      ;(lightSliderOutputElement.textContent = isSliderSupported
        ? '' + Math.round(sliderValue) + sliderSuffix
        : '不支持'),
        lightSliderInput.style.setProperty('--hb-light-slider-progress', progressCss),
        lightSliderInput.style.setProperty('--progress-pct', progressCss),
        lightSliderInput.style.setProperty('--progress', progressCss),
        lightSliderInput.style.setProperty('--range-progress', progressCss)
      // 轨道配色由 renderer.css / 主题令牌按进度变量绘制，不再写内联 background 覆盖主题。
      shouldNotifyChange &&
        isSliderSupported &&
        onLightVisualChange?.(
          sliderPayloadKey === 'brightness_pct'
            ? {
                brightnessPercent: sliderValue,
              }
            : {
                colorTemperatureKelvin: sliderValue,
                colorRgb: null as any,
              },
        )
    }
    updateSliderValue(),
      lightSliderInput.addEventListener('input', () => {
        resyncLightDetails(),
          updateSliderValue({
            notify: true,
          })
      }),
      lightSliderInput.addEventListener('change', async () => {
        if (!isLightInteractive || !isSliderSupported || isLightSliderCommitPending) return
        const previousSliderValue = lightSliderInput.value
        isLightSliderCommitPending = true
        lightSliderInput.disabled = true
        lightDetailsControlsElement.setAttribute('aria-busy', 'true')
        try {
          await this.callEntityService('light', 'turn_on', lightEntityId, {
            [sliderPayloadKey]: Number(lightSliderInput.value),
          }),
            onLightTurnOn?.()
        } catch (sliderCommitError: any) {
          lightSliderInput.value = previousSliderValue
          updateSliderValue({ notify: true }),
            this.options.onError?.(sliderCommitError),
            (lightSliderOutputElement.textContent = '设置失败')
        } finally {
          isLightSliderCommitPending = false
          lightSliderInput.disabled = !isSliderSupported
          lightDetailsControlsElement.removeAttribute('aria-busy')
        }
      })
    const lightSliderLegend = domElement(document, 'span', 'hb-light-details-slider-legend')
    const lightSliderMinimumLabel = domElement(document, 'small', null, sliderMinimumLabel)
    const lightSliderMaximumLabel = document.createElement('small')
    ;(lightSliderMaximumLabel.textContent = sliderMaximumLabel),
      lightSliderLegend.append(lightSliderMinimumLabel, lightSliderMaximumLabel),
      lightSliderField.append(lightSliderHeading, lightSliderInput, lightSliderLegend),
      lightDetailsControlsElement.append(lightSliderField),
      sliderByPayloadKey.set(sliderPayloadKey, {
        root: lightSliderField,
        input: lightSliderInput,
        updateSliderValue: updateSliderValue,
        supported: isSliderSupported,
      })
  }
  let lightColorPickerPanel: any = null,
    lightColorHs: any = null,
    isColorPickerBound = false
  if (hasColorPicker) {
    const initialColorHs = lightColorHsImpl(lightStateAttributes) || [0, 0]
    ;(lightColorHs = {
      hue: Number(initialColorHs[0]) || 0,
      saturation: Number(initialColorHs[1]) || 0,
    }),
      (lightColorPickerPanel = document.createElement('div')),
      (lightColorPickerPanel.className = 'hb-light-color-picker'),
      lightColorPickerPanel.setAttribute('role', 'slider'),
      lightColorPickerPanel.setAttribute('tabindex', isLightInteractive ? '0' : '-1'),
      lightColorPickerPanel.setAttribute('aria-label', '选择灯光颜色')
    const colorPickerGlowIcon = domElement(document, 'i', 'hb-light-color-picker-glow')
    const colorPickerHandleIcon = document.createElement('i')
    ;(colorPickerHandleIcon.className = 'hb-light-color-picker-handle'),
      lightColorPickerPanel.append(colorPickerGlowIcon, colorPickerHandleIcon)
    const measureColorPickerPoint = () => lightColorPickerPointFromHs([lightColorHs.hue, lightColorHs.saturation]),
      syncColorPicker = ({
        hue: nextHue = lightColorHs.hue,
        saturation: nextSaturation = lightColorHs.saturation,
      } = {}) => {
        ;(lightColorHs.hue = (((Number(nextHue) || 0) % 360) + 360) % 360),
          (lightColorHs.saturation = Math.max(0, Math.min(100, Number(nextSaturation) || 0)))
        const colorPickerPoint = measureColorPickerPoint(),
          lightColorRgb = hsToRgbColor([lightColorHs.hue, lightColorHs.saturation]),
          lightColorCss = 'rgb(' + lightColorRgb!.join(',') + ')'
        lightColorPickerPanel.style.setProperty('--hb-light-color-picker-x', colorPickerPoint.x * 100 + '%'),
          lightColorPickerPanel.style.setProperty('--hb-light-color-picker-y', colorPickerPoint.y * 100 + '%'),
          lightColorPickerPanel.style.setProperty('--hb-light-color-picker-color', lightColorCss),
          lightColorPickerPanel.setAttribute(
            'aria-valuetext',
            '色相 ' + Math.round(lightColorHs.hue) + ' 度，饱和度 ' + Math.round(lightColorHs.saturation) + '%',
          ),
          onLightVisualChange?.({
            colorHs: [lightColorHs.hue, lightColorHs.saturation],
            colorRgb: lightColorRgb,
          })
      },
      applyColorPickerPointer = (colorPointerEvent: any) => {
        const colorPickerRect = lightColorPickerPanel.getBoundingClientRect()
        if (!colorPickerRect.width || !colorPickerRect.height) return
        const pickerX = Math.max(
            0,
            Math.min(1, (colorPointerEvent.clientX - colorPickerRect.left) / colorPickerRect.width),
          ),
          pickerY = Math.max(
            0,
            Math.min(1, (colorPointerEvent.clientY - colorPickerRect.top) / colorPickerRect.height),
          ),
          [pickedHue, pickedSaturation] = lightColorPickerHsFromPoint(pickerX, pickerY)
        syncColorPicker({
          hue: pickedHue,
          saturation: pickedSaturation,
        })
      },
      commitColorPicker = async () => {
        if (!(!isLightInteractive || isColorPickerBound)) {
          ;(isColorPickerBound = true), lightColorPickerPanel.setAttribute('aria-busy', 'true')
          try {
            await this.callEntityService(
              'light',
              'turn_on',
              lightEntityId,
              lightColorServiceData(lightStateAttributes, [lightColorHs.hue, lightColorHs.saturation]),
            ),
              onLightTurnOn?.()
          } catch (colorPickerError: any) {
            this.options.onError?.(colorPickerError)
          } finally {
            ;(isColorPickerBound = false), lightColorPickerPanel.removeAttribute('aria-busy')
          }
        }
      }
    lightColorPickerPanel.addEventListener('pointerdown', (pickerPointerDownEvent: any) => {
      isLightInteractive &&
        (lightColorPickerPanel.setPointerCapture?.(pickerPointerDownEvent.pointerId),
        (lightColorPickerPanel.dataset.dragging = 'true'),
        applyColorPickerPointer(pickerPointerDownEvent),
        pickerPointerDownEvent.preventDefault())
    }),
      lightColorPickerPanel.addEventListener('pointermove', (pickerPointerMoveEvent: any) => {
        lightColorPickerPanel.dataset.dragging === 'true' && applyColorPickerPointer(pickerPointerMoveEvent)
      })
    const endColorPickerDrag = async (pickerPointerUpEvent: any) => {
      lightColorPickerPanel.dataset.dragging === 'true' &&
        ((lightColorPickerPanel.dataset.dragging = 'false'),
        lightColorPickerPanel.releasePointerCapture?.(pickerPointerUpEvent.pointerId),
        await commitColorPicker())
    }
    lightColorPickerPanel.addEventListener('pointerup', endColorPickerDrag),
      lightColorPickerPanel.addEventListener('pointercancel', endColorPickerDrag),
      lightColorPickerPanel.addEventListener('keydown', async (colorPickerKeyEvent: any) => {
        if (!isLightInteractive) return
        const keyboardStep = colorPickerKeyEvent.shiftKey ? 10 : 3
        let { hue: keyboardHue, saturation: keyboardSaturation }: any = lightColorHs
        if (colorPickerKeyEvent.key === 'ArrowLeft') keyboardHue -= keyboardStep
        else {
          if (colorPickerKeyEvent.key === 'ArrowRight') keyboardHue += keyboardStep
          else {
            if (colorPickerKeyEvent.key === 'ArrowUp') keyboardSaturation -= keyboardStep
            else {
              if (colorPickerKeyEvent.key === 'ArrowDown') keyboardSaturation += keyboardStep
              else {
                if (colorPickerKeyEvent.key === 'Enter' || colorPickerKeyEvent.key === ' ') {
                  await commitColorPicker(), colorPickerKeyEvent.preventDefault()
                  return
                } else return
              }
            }
          }
        }
        syncColorPicker({
          hue: keyboardHue,
          saturation: keyboardSaturation,
        }),
          colorPickerKeyEvent.preventDefault()
      }),
      (lightColorPickerPanel.syncColorPicker = syncColorPicker),
      (lightColorPickerPanel.cleanupColorPicker = () => {
        lightColorPickerPanel.dataset.dragging = 'false'
      }),
      syncColorPicker(),
      lightDetailsControlsElement.append(lightColorPickerPanel)
  }
  const maxMiredsKelvin = Number.isFinite(Number(lightStateAttributes.max_mireds))
      ? 1000000 / Number(lightStateAttributes.max_mireds)
      : 2000,
    minMiredsKelvin = Number.isFinite(Number(lightStateAttributes.min_mireds))
      ? 1000000 / Number(lightStateAttributes.min_mireds)
      : 6500,
    minColorTemperatureKelvin = Number(lightStateAttributes.min_color_temp_kelvin) || maxMiredsKelvin,
    maxColorTemperatureKelvin = Number(lightStateAttributes.max_color_temp_kelvin) || minMiredsKelvin,
    miredColorTemperatureKelvin = Number.isFinite(Number(lightStateAttributes.color_temp))
      ? 1000000 / Number(lightStateAttributes.color_temp)
      : minColorTemperatureKelvin,
    currentColorTemperatureKelvin = Number(lightStateAttributes.color_temp_kelvin) || miredColorTemperatureKelvin
  ;(!hasColorPicker || supportsColorTemperature) &&
    syncLightSlider({
      label: '色温',
      value: currentColorTemperatureKelvin,
      minimum: Math.round(minColorTemperatureKelvin),
      maximum: Math.round(maxColorTemperatureKelvin),
      step: 50,
      suffix: 'K',
      dataKey: 'color_temp_kelvin',
      className: 'hb-light-details-temperature',
      icon: 'thermometer',
      minimumLabel: '暖色',
      maximumLabel: '冷色',
      supported: supportsColorTemperature,
    })
  const brightnessByte = Number.isFinite(Number(lightStateAttributes.brightness))
    ? (Number(lightStateAttributes.brightness) / 255) * 100
    : 100
  syncLightSlider({
    label: '亮度',
    value: brightnessByte,
    minimum: 1,
    maximum: 100,
    step: 1,
    suffix: '%',
    dataKey: 'brightness_pct',
    className: 'hb-light-details-brightness',
    icon: 'white-balance-sunny',
    minimumLabel: '暗',
    maximumLabel: '亮',
    supported: supportsBrightness,
  })
  let lightPresetPending: any = null,
    presetTimeoutTimer = 0,
    previousLightState = lightState
  const resyncLightDetails = ({ resync: shouldResync = false } = {}) => {
      window.clearTimeout(presetTimeoutTimer),
        (presetTimeoutTimer = 0),
        (lightPresetPending = null),
        shouldResync && lightDetailsControlsElement.syncLightState?.(previousLightState)
    },
    presetTimeoutTick = () => {
      if ((window.clearTimeout(presetTimeoutTimer), (presetTimeoutTimer = 0), !lightPresetPending)) return
      const presetNowMs = Date.now(),
        presetDecision = lightPresetPendingDecision(lightPresetPending, presetNowMs)
      if (presetDecision === 'confirmed' || presetDecision === 'timeout') {
        resyncLightDetails({
          resync: true,
        })
        return
      }
      const presetHoldMs = lightPresetPending.latestMatches
        ? Math.min(
            lightPresetPending.expiresAt,
            Math.max(
              lightPresetPending.minimumHoldUntil,
              lightPresetPending.matchStartedAt + LIGHT_PRESET_STABLE_CONFIRMATION_MS,
            ),
          )
        : lightPresetPending.expiresAt
      presetTimeoutTimer = window.setTimeout(presetTimeoutTick, Math.max(50, presetHoldMs - presetNowMs))
    },
    lightPresetDefinitions = LIGHT_DETAIL_PRESET_DEFINITIONS,
    colorTemperatureFromPercent = (presetEntry: any) =>
      relativeLightColorTemperature(
        minColorTemperatureKelvin,
        maxColorTemperatureKelvin,
        presetEntry.colorTemperaturePercent,
      ),
    lightPresetsBox = document.createElement('div')
  ;(lightPresetsBox.className = 'hb-light-details-presets'),
    (lightPresetsBox.hidden = hasColorPicker || (!supportsBrightness && !supportsColorTemperatureControl))
  const lightPresetEntries = lightPresetDefinitions.map((presetDefinition) => {
    const lightPresetButton = document.createElement('button')
    ;(lightPresetButton.type = 'button'), (lightPresetButton.disabled = !isLightEntity)
    const lightPresetLabel = domElement(document, 'strong', null, presetDefinition.label)
    const lightPresetDetailElement = document.createElement('small')
    return (
      (lightPresetDetailElement.textContent = supportsBrightness ? presetDefinition.detail : '开启'),
      lightPresetButton.append(lightPresetLabel, lightPresetDetailElement),
      lightPresetButton.addEventListener('click', async () => {
        if (!isLightInteractive || !isLightEntity) return
        const presetColorTemperatureKelvin = colorTemperatureFromPercent(presetDefinition),
          lightPresetServicePayload: ComponentPayload = {}
        supportsBrightness &&
          Object.assign(
            lightPresetServicePayload,
            lightPresetBrightnessServiceData(presetDefinition.brightnessPercent),
          ),
          supportsColorTemperatureControl &&
            (lightPresetServicePayload.color_temp_kelvin = Math.round(presetColorTemperatureKelvin)),
          window.clearTimeout(presetTimeoutTimer)
        const presetStartedAtMs = Date.now()
        ;(lightPresetPending = {
          brightnessPercent: presetDefinition.brightnessPercent,
          colorTemperatureKelvin: presetColorTemperatureKelvin,
          minimumHoldUntil: presetStartedAtMs + LIGHT_PRESET_MINIMUM_HOLD_MS,
          expiresAt: presetStartedAtMs + LIGHT_PRESET_MAXIMUM_HOLD_MS,
          latestMatches: false,
          matchStartedAt: null as any,
        }),
          presetTimeoutTick()
        const brightnessSlider = sliderByPayloadKey.get('brightness_pct')
        brightnessSlider?.supported &&
          ((brightnessSlider.input.value = String(presetDefinition.brightnessPercent)),
          brightnessSlider.updateSliderValue({
            notify: true,
          }))
        const colorTemperatureSlider = sliderByPayloadKey.get('color_temp_kelvin')
        colorTemperatureSlider?.supported &&
          ((colorTemperatureSlider.input.value = String(presetColorTemperatureKelvin)),
          colorTemperatureSlider.updateSliderValue({
            notify: true,
          }))
        for (const presetControl of lightPresetEntries)
          presetControl.button.classList.toggle('is-active', presetControl.button === lightPresetButton)
        onLightVisualChange?.({
          isOn: true,
          ...(supportsBrightness
            ? {
                brightnessPercent: presetDefinition.brightnessPercent,
              }
            : {}),
          ...(supportsColorTemperatureControl
            ? {
                colorTemperatureKelvin: presetColorTemperatureKelvin,
              }
            : {}),
        }),
          onLightTurnOn?.()
        try {
          await this.callEntityService('light', 'turn_on', lightEntityId, lightPresetServicePayload)
        } catch (presetApplyError: any) {
          resyncLightDetails({
            resync: true,
          }),
            lightPresetButton.classList.remove('is-active'),
            this.options.onError?.(presetApplyError)
        }
      }),
      lightPresetsBox.append(lightPresetButton),
      {
        button: lightPresetButton,
        ...presetDefinition,
      }
    )
  })
  lightDetailsControlsElement.append(lightPresetsBox),
    lightDetailsControlsElement.prepend(lightModeSelect),
    lightDetailsControlsElement.classList.toggle('has-mode-switch', lightControlModes.length > 1)
  const syncLightStateDetails = (nextLightDetailsState: any) => {
    const lightDetailsAttributes = nextLightDetailsState?.attributes || {},
      isLightOn = nextLightDetailsState?.state === 'on',
      brightnessPercentReported = Number.isFinite(Number(lightDetailsAttributes.brightness))
        ? (Number(lightDetailsAttributes.brightness) / 255) * 100
        : NaN,
      colorTempKelvinReported = Number.isFinite(Number(lightDetailsAttributes.color_temp))
        ? 1000000 / Number(lightDetailsAttributes.color_temp)
        : NaN,
      reportedColorTemperatureKelvin = Number(lightDetailsAttributes.color_temp_kelvin) || colorTempKelvinReported
    for (const presetControlEntry of lightPresetEntries) {
      const presetColorTemperatureTarget = colorTemperatureFromPercent(presetControlEntry),
        colorTemperatureTolerance = Math.max(50, (maxColorTemperatureKelvin - minColorTemperatureKelvin) * 0.06),
        finite3 =
          !supportsBrightness ||
          (Number.isFinite(brightnessPercentReported) &&
            Math.abs(brightnessPercentReported - presetControlEntry.brightnessPercent) <= 4),
        finite4 =
          !supportsColorTemperatureControl ||
          (Number.isFinite(reportedColorTemperatureKelvin) &&
            Math.abs(reportedColorTemperatureKelvin - presetColorTemperatureTarget) <= colorTemperatureTolerance)
      presetControlEntry.button.classList.toggle('is-active', isLightOn && finite3 && finite4)
    }
  }
  return (
    syncLightStateDetails(lightState),
    (lightDetailsControlsElement.syncLightState = (lightStateArg) => {
      if (!lightStateArg) return
      previousLightState = lightStateArg
      const lightRealtimeAttributes = lightStateArg.attributes || {}
      lightRealtimeAttributes.color_mode &&
        applyLightMode(lightControlMode(lightRealtimeAttributes.color_mode, lightControlModes))
      const colorTemperatureSliderControl = sliderByPayloadKey.get('color_temp_kelvin'),
        realtimeColorTempKelvinReported = Number.isFinite(Number(lightRealtimeAttributes.color_temp))
          ? 1000000 / Number(lightRealtimeAttributes.color_temp)
          : NaN,
        realtimeColorTemperatureKelvin =
          Number(lightRealtimeAttributes.color_temp_kelvin) || realtimeColorTempKelvinReported,
        brightnessSliderControl = sliderByPayloadKey.get('brightness_pct'),
        realtimeBrightnessPercentReported = Number.isFinite(Number(lightRealtimeAttributes.brightness))
          ? (Number(lightRealtimeAttributes.brightness) / 255) * 100
          : NaN
      if (lightPresetPending) {
        const finite5 =
            !supportsBrightness ||
            (Number.isFinite(realtimeBrightnessPercentReported) &&
              Math.abs(realtimeBrightnessPercentReported - lightPresetPending.brightnessPercent) <= 4),
          finite6 =
            !supportsColorTemperatureControl ||
            (Number.isFinite(realtimeColorTemperatureKelvin) &&
              Math.abs(realtimeColorTemperatureKelvin - lightPresetPending.colorTemperatureKelvin) <= 220),
          isLightStateMatching = finite5 && finite6
        isLightStateMatching && !lightPresetPending.latestMatches && (lightPresetPending.matchStartedAt = Date.now()),
          isLightStateMatching || (lightPresetPending.matchStartedAt = null),
          (lightPresetPending.latestMatches = isLightStateMatching),
          presetTimeoutTick()
      }
      const pendingColorTemperatureKelvin =
          lightPresetPending?.colorTemperatureKelvin ?? realtimeColorTemperatureKelvin,
        pendingBrightnessPercent = lightPresetPending?.brightnessPercent ?? realtimeBrightnessPercentReported
      if (
        (colorTemperatureSliderControl?.supported &&
          Number.isFinite(pendingColorTemperatureKelvin) &&
          ((colorTemperatureSliderControl.input.value = String(pendingColorTemperatureKelvin)),
          colorTemperatureSliderControl.updateSliderValue()),
        brightnessSliderControl?.supported &&
          Number.isFinite(pendingBrightnessPercent) &&
          ((brightnessSliderControl.input.value = String(pendingBrightnessPercent)),
          brightnessSliderControl.updateSliderValue()),
        lightColorPickerPanel)
      ) {
        const realtimeColorHs = lightColorHsImpl(lightRealtimeAttributes)
        realtimeColorHs &&
          lightColorPickerPanel.syncColorPicker({
            hue: realtimeColorHs[0],
            saturation: realtimeColorHs[1],
          })
      }
      syncLightStateDetails(
        lightPresetPending
          ? {
              state: 'on',
              attributes: {
                ...lightRealtimeAttributes,
                ...(supportsBrightness
                  ? {
                      brightness: (lightPresetPending.brightnessPercent / 100) * 255,
                    }
                  : {}),
                ...(supportsColorTemperatureControl
                  ? {
                      color_temp_kelvin: lightPresetPending.colorTemperatureKelvin,
                    }
                  : {}),
              },
            }
          : lightStateArg,
      )
      const visualColorTemperature = lightVisualValueForCapability(
          supportsColorTemperatureControl,
          pendingColorTemperatureKelvin,
          UNSUPPORTED_LIGHT_VISUAL_TEMPERATURE_KELVIN,
        ),
        visualBrightnessPercent = lightVisualValueForCapability(
          supportsBrightness,
          pendingBrightnessPercent,
          UNSUPPORTED_LIGHT_VISUAL_BRIGHTNESS_PERCENT,
        )
      onLightVisualChange?.({
        isOn: lightStateArg.state === 'on',
        colorTemperatureKelvin: visualColorTemperature,
        brightnessPercent: visualBrightnessPercent,
        colorRgb: hasColorPicker ? lightColorRgbImpl(lightRealtimeAttributes) : null,
      })
    }),
    applyLightMode(currentLightMode),
    lightDetailsControlsElement.syncLightState(lightState),
    (lightDetailsControlsElement.cleanupLightDetails = () => {
      resyncLightDetails(), lightColorPickerPanel?.cleanupColorPicker?.()
    }),
    lightDetailsControlsElement
  )
}

export async function browseMedia(
  _self: PanelRenderer,
  mediaEntityId: any,
  mediaContentId = 'media-source://',
  mediaContentType = '',
) {
  const mediaResponse = await fetch('/api/v1/ha/media/browse', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        entityId: mediaEntityId,
        mediaContentId: mediaContentId,
        mediaContentType: mediaContentType,
      }),
    }),
    mediaResponseBody = await mediaResponse.json().catch(() => ({}))
  if (!mediaResponse.ok) throw new Error(mediaResponseBody.detail || '媒体目录读取失败。')
  return mediaResponseBody.result || {}
}
export function createMediaBrowserControl(
  self: PanelRenderer,
  mediaBrowserEntityId: any,
  { preview: isMediaPreview = false } = {},
) {
  const mediaBrowserRootElement = domElement(document, 'section', 'hb-media-browser')
  const mediaBrowserTriggerElement = document.createElement('button')
  ;(mediaBrowserTriggerElement.type = 'button'),
    (mediaBrowserTriggerElement.className = 'hb-media-browser-trigger'),
    (mediaBrowserTriggerElement.innerHTML = '<span aria-hidden="true"></span>'),
    mediaBrowserTriggerElement.setAttribute('aria-label', '选择本地媒体'),
    mediaBrowserTriggerElement.setAttribute('title', '选择本地媒体'),
    mediaBrowserTriggerElement.setAttribute('aria-expanded', 'false'),
    (mediaBrowserTriggerElement.disabled = isMediaPreview)
  const mediaBrowserPanelElement = document.createElement('div')
  ;(mediaBrowserPanelElement.className = 'hb-media-browser-panel'), (mediaBrowserPanelElement.hidden = true)
  const mediaBrowserToolbarElement = domElement(document, 'div', 'hb-media-browser-toolbar')
  const mediaBrowserBackElement = document.createElement('button')
  ;(mediaBrowserBackElement.type = 'button'),
    (mediaBrowserBackElement.className = 'hb-media-browser-back'),
    (mediaBrowserBackElement.textContent = '返回'),
    (mediaBrowserBackElement.hidden = true)
  const mediaBrowserLocationElement = document.createElement('strong')
  ;(mediaBrowserLocationElement.className = 'hb-media-browser-location'),
    (mediaBrowserLocationElement.textContent = '媒体库')
  const mediaBrowserStatusElement = domElement(document, 'span', 'hb-media-browser-status')
  const mediaBrowserCloseElement = document.createElement('button')
  ;(mediaBrowserCloseElement.type = 'button'),
    (mediaBrowserCloseElement.className = 'hb-media-browser-close'),
    (mediaBrowserCloseElement.textContent = '×'),
    mediaBrowserCloseElement.setAttribute('aria-label', '关闭媒体选择'),
    mediaBrowserToolbarElement.append(
      mediaBrowserBackElement,
      mediaBrowserLocationElement,
      mediaBrowserStatusElement,
      mediaBrowserCloseElement,
    )
  const mediaBrowserListElement = document.createElement('div')
  ;(mediaBrowserListElement.className = 'hb-media-browser-list'),
    mediaBrowserPanelElement.append(mediaBrowserToolbarElement, mediaBrowserListElement),
    mediaBrowserRootElement.append(mediaBrowserTriggerElement)
  let currentContentId = 'media-source://',
    currentContentType = '',
    mediaHistoryEntries: any = [],
    isMediaBusy = false,
    isMediaAvailable = false
  const setMediaStatus = (mediaStatusText = '') => {
      mediaBrowserStatusElement.textContent = mediaStatusText
    },
    closeMediaBrowser = () => {
      ;(mediaBrowserPanelElement.hidden = true), mediaBrowserTriggerElement.setAttribute('aria-expanded', 'false')
    },
    setMediaBusy = (busyFlag: any) => {
      ;(isMediaBusy = !!busyFlag),
        (mediaBrowserTriggerElement.disabled = isMediaPreview || isMediaBusy || !isMediaAvailable),
        (mediaBrowserBackElement.disabled = isMediaBusy),
        mediaBrowserListElement.querySelectorAll('button').forEach((mediaButtonElement) => {
          mediaButtonElement.disabled = isMediaBusy
        })
    },
    mediaItemTitle = (mediaEntry: any) =>
      String(mediaEntry?.title || mediaEntry?.name || mediaEntry?.media_content_id || '未命名媒体'),
    loadMediaDirectory = async (
      targetContentId: any,
      targetContentType = '',
      { pushHistory: shouldPushHistory = true } = {},
    ) => {
      if (!(isMediaBusy || isMediaPreview || !isMediaAvailable)) {
        setMediaBusy(true), setMediaStatus('读取中…')
        try {
          const browseMedia = await self.browseMedia(mediaBrowserEntityId, targetContentId, targetContentType)
          shouldPushHistory &&
            currentContentId !== targetContentId &&
            mediaHistoryEntries.push({
              id: currentContentId,
              type: currentContentType,
              title: mediaBrowserLocationElement.textContent,
            }),
            (currentContentId = targetContentId),
            (currentContentType = targetContentType || ''),
            (mediaBrowserLocationElement.textContent = mediaItemTitle(browseMedia) || '媒体库'),
            (mediaBrowserBackElement.hidden = mediaHistoryEntries.length === 0),
            mediaBrowserListElement.replaceChildren()
          const mediaChildren = Array.isArray(browseMedia?.children) ? browseMedia.children : []
          if (!mediaChildren.length) {
            const mediaEmptyElement = document.createElement('p')
            ;(mediaEmptyElement.className = 'hb-media-browser-empty'),
              (mediaEmptyElement.textContent = '此处没有可播放的媒体。'),
              mediaBrowserListElement.append(mediaEmptyElement)
          }
          mediaChildren.forEach((mediaChildEntry: any) => {
            const mediaItemElement = domElement(document, 'div', 'hb-media-browser-item')
            const mediaItemTitleElement = document.createElement('span')
            ;(mediaItemTitleElement.className = 'hb-media-browser-item-title'),
              (mediaItemTitleElement.textContent = mediaItemTitle(mediaChildEntry))
            const mediaItemActionElement = document.createElement('button')
            mediaItemActionElement.type = 'button'
            const isMediaExpandable = !!(mediaChildEntry?.can_expand || mediaChildEntry?.children),
              isMediaPlayable = !!mediaChildEntry?.can_play
            ;(mediaItemActionElement.textContent = isMediaExpandable ? '打开' : '播放'),
              (mediaItemActionElement.disabled = !isMediaExpandable && !isMediaPlayable),
              mediaItemActionElement.addEventListener('click', async () => {
                if (isMediaExpandable) {
                  await loadMediaDirectory(mediaChildEntry.media_content_id, mediaChildEntry.media_content_type || '', {
                    pushHistory: true,
                  })
                  return
                }
                if (!(!isMediaPlayable || isMediaBusy)) {
                  setMediaBusy(true), setMediaStatus('发送播放…')
                  try {
                    await self.callEntityService('media_player', 'play_media', mediaBrowserEntityId, {
                      media_content_id: mediaChildEntry.media_content_id,
                      media_content_type: mediaChildEntry.media_content_type || 'music',
                    }),
                      setMediaStatus('')
                  } catch (mediaPlayError: any) {
                    setMediaStatus(mediaPlayError.message || '播放失败'), self.options.onError?.(mediaPlayError)
                  } finally {
                    setMediaBusy(false)
                  }
                }
              }),
              mediaItemElement.append(mediaItemTitleElement, mediaItemActionElement),
              mediaBrowserListElement.append(mediaItemElement)
          }),
            (mediaBrowserPanelElement.hidden = false),
            mediaBrowserTriggerElement.setAttribute('aria-expanded', 'true'),
            setMediaStatus(mediaChildren.length ? mediaChildren.length + ' 项' : '')
        } catch (mediaLoadError: any) {
          const mediaErrorMessage = String(mediaLoadError?.message || '媒体目录读取失败')
          setMediaStatus(
            mediaErrorMessage.includes('Media directory does not exist') ? '此目录暂无媒体' : mediaErrorMessage,
          ),
            mediaBrowserListElement.replaceChildren()
          const mediaErrorElement = document.createElement('p')
          ;(mediaErrorElement.className = 'hb-media-browser-empty'),
            (mediaErrorElement.textContent = mediaErrorMessage.includes('Media directory does not exist')
              ? '此目录暂无可用媒体。'
              : mediaErrorMessage),
            mediaBrowserListElement.append(mediaErrorElement),
            (mediaBrowserPanelElement.hidden = false),
            mediaBrowserTriggerElement.setAttribute('aria-expanded', 'true')
        } finally {
          setMediaBusy(false)
        }
      }
    }
  return (
    mediaBrowserTriggerElement.addEventListener('click', () => {
      if (!mediaBrowserPanelElement.hidden) {
        closeMediaBrowser()
        return
      }
      loadMediaDirectory(currentContentId, currentContentType, {
        pushHistory: false,
      })
    }),
    mediaBrowserCloseElement.addEventListener('click', closeMediaBrowser),
    mediaBrowserBackElement.addEventListener('click', async () => {
      const pop = mediaHistoryEntries.pop()
      pop &&
        (await loadMediaDirectory(pop.id, pop.type, {
          pushHistory: false,
        }),
        (mediaBrowserLocationElement.textContent = pop.title || '媒体库'),
        (mediaBrowserBackElement.hidden = mediaHistoryEntries.length === 0))
    }),
    {
      root: mediaBrowserRootElement,
      panel: mediaBrowserPanelElement,
      sync: (mediaSyncState: any) => {
        ;(isMediaAvailable = !!(Number(mediaSyncState?.attributes?.supported_features || 0) & 512)),
          (mediaBrowserRootElement.hidden = !isMediaAvailable),
          isMediaAvailable || closeMediaBrowser(),
          (mediaBrowserTriggerElement.disabled = isMediaPreview || isMediaBusy || !isMediaAvailable)
      },
      cleanup: () => {
        mediaBrowserRootElement.remove(), mediaBrowserPanelElement.remove()
      },
    }
  )
}
export function openInteraction3dCameraPreview(
  self: PanelRenderer,
  cameraControlComponent: any,
  cameraPreviewCloseHandler: any,
  cameraPreviewOptions: Record<string, any> = {},
) {
  self.showCameraPreview(
    {
      id: 'camera:' + cameraControlComponent.id,
      type: 'camera',
      properties: {
        label: cameraControlComponent.label,
        // go2rtc 来源要连地址一起带进来，否则 3D 预览只会退到 HA 的 HLS。
        cameraSource: cameraControlComponent.cameraSource,
        go2rtcUrl: cameraControlComponent.go2rtcUrl,
        // 画面比例（原始 / 压缩 16:9）随属性带进弹窗，预览阶段据此切换舞台比例。
        fit: cameraControlComponent.fit,
      },
      bindings: {
        entity: {
          entityId: cameraControlComponent.entityId,
        },
      },
    },
    {
      interaction3d: {
        ...cameraPreviewOptions,
        cameraId: cameraControlComponent.id || '',
        secondSource: cameraControlComponent.secondSource,
      },
      // 中继取址要「interaction3d 组件 id + 标记 id」这一对，弹窗自己没有，得由舞台传下来。
      projectId: cameraPreviewOptions.projectId || '',
      componentId: cameraPreviewOptions.componentId || '',
      cameraId: cameraControlComponent.id || '',
    },
  )
  const detailsDialog = self.detailsDialog
  return (
    detailsDialog?.addEventListener('close', cameraPreviewCloseHandler, {
      once: true,
    }),
    {
      updateLayout: () => detailsDialog?.resizeInteraction3d?.(),
      close: () => {
        detailsDialog?.removeEventListener('close', cameraPreviewCloseHandler), detailsDialog?.close()
      },
      contains: (domTargetNode: any) => detailsDialog?.contains(domTargetNode),
    }
  )
}
export function showCameraPreview(
  self: PanelRenderer,
  cameraComponent: any,
  {
    preview: isCameraPreview = false,
    interaction3d: cameraInteractionConfig = null,
    projectId: cameraPreviewProjectId = '',
    componentId: cameraPreviewComponentId = '',
    cameraId: cameraPreviewCameraId = '',
  }: any = {},
) {
  const cameraEntityId = cameraComponent.bindings?.entity?.entityId,
    // go2rtc 来源可以完全不绑 HA 实体，地址即配置。
    cameraGo2rtcUrl =
      cameraComponent.properties?.cameraSource === 'go2rtc'
        ? String(cameraComponent.properties?.go2rtcUrl || '').trim()
        : ''
  if (!cameraEntityId && !cameraGo2rtcUrl) throw new Error('该摄像头控件没有关联实体。')
  self.closeRuntimeDialog()
  const cameraPreviewDialog: ComponentDialogElement = document.createElement('dialog')
  ;(cameraPreviewDialog.className = 'hb-camera-preview-dialog fit-media-ratio'),
    (cameraPreviewDialog.dataset.componentId = cameraComponent.id || '')
  const cameraPreviewCard = domElement(document, 'div', 'hb-camera-preview-card')
  const cameraPreviewHeading = domElement(document, 'div', 'hb-camera-preview-heading')
  const cameraPreviewTitleBox = document.createElement('div'),
    cameraPreviewTitle = document.createElement('strong')
  cameraPreviewTitle.textContent = componentDialogTitle(cameraComponent, '摄像头实时预览')
  cameraPreviewDialog.setAttribute('aria-label', cameraPreviewTitle.textContent)
  const cameraPreviewStatus = document.createElement('span')
  ;(cameraPreviewStatus.className = 'hb-camera-preview-status'),
    (cameraPreviewStatus.textContent = cameraInteractionConfig ? '正在加载画面' : '正在连接'),
    cameraPreviewStatus.classList.add('is-connecting'),
    cameraPreviewTitleBox.append(cameraPreviewTitle, cameraPreviewStatus)
  const cameraPreviewCloseButton = document.createElement('button')
  ;(cameraPreviewCloseButton.type = 'button'),
    cameraPreviewCloseButton.setAttribute('aria-label', '关闭摄像头预览'),
    (cameraPreviewCloseButton.textContent = '×'),
    // 3D 聚焦弹窗与扫地机一致：靠点外部 / Esc 关闭，标题栏不放 × 按钮。
    cameraPreviewHeading.append(cameraPreviewTitleBox, ...(cameraInteractionConfig ? [] : [cameraPreviewCloseButton]))
  const cameraDeviceVisualSection = document.createElement('section')
  ;(cameraDeviceVisualSection.className = 'hb-camera-device-visual'),
    cameraDeviceVisualSection.setAttribute('aria-hidden', 'true')
  const cameraDeviceMountIcon = domElement(document, 'i', 'hb-camera-device-mount')
  const cameraDeviceArmIcon = domElement(document, 'i', 'hb-camera-device-arm')
  const cameraDeviceBody = domElement(document, 'div', 'hb-camera-device-body')
  const cameraDeviceLensIcon = domElement(document, 'i', 'hb-camera-device-lens')
  const cameraDeviceLedIcon = document.createElement('i')
  ;(cameraDeviceLedIcon.className = 'hb-camera-device-led'),
    cameraDeviceBody.append(cameraDeviceLensIcon, cameraDeviceLedIcon),
    cameraDeviceVisualSection.append(cameraDeviceMountIcon, cameraDeviceArmIcon, cameraDeviceBody)
  let cameraMotionTimeoutId = 0,
    cameraMotionAnimation: any = null,
    cameraPreviousAngle = 0
  const formatCameraTiltTransform = (tiltAngleDeg: any, tiltScaleFactor = 0) =>
      'translateX(-50%) perspective(260px) rotateY(' +
      tiltAngleDeg +
      'deg) rotateZ(' +
      tiltAngleDeg * 0.035 +
      'deg) translateY(' +
      tiltScaleFactor +
      'px)',
    cameraTiltTick = () => {
      if (!cameraDeviceBody.isConnected) return
      const cameraTiltAngles = [-22, -16, -9, -4, 0, 6, 12, 18, 23].filter(
          (filteredAngle) => Math.abs(filteredAngle - cameraPreviousAngle) >= 7,
        ),
        cameraTargetAngle = cameraTiltAngles[Math.floor(Math.random() * cameraTiltAngles.length)] ?? 0,
        cameraTiltDirection = Math.sign(cameraTargetAngle - cameraPreviousAngle) || 1,
        abs = Math.abs(cameraTargetAngle - cameraPreviousAngle),
        round = Math.round(430 + abs * 18 + Math.random() * 320),
        cameraOvershootAngle = cameraTargetAngle + cameraTiltDirection * (1.4 + Math.random() * 2.2),
        cameraJitterAmount = Math.random() * 1.4 - 0.7
      cameraDeviceLensIcon.style.setProperty('--hb-camera-lens-shift', (cameraTargetAngle / 23) * 2.5 + 'px'),
        cameraMotionAnimation?.cancel(),
        (cameraMotionAnimation = cameraDeviceBody.animate(
          [
            {
              transform: formatCameraTiltTransform(cameraPreviousAngle, 0),
              offset: 0,
            },
            {
              transform: formatCameraTiltTransform(cameraOvershootAngle, cameraJitterAmount),
              offset: 0.78,
            },
            {
              transform: formatCameraTiltTransform(cameraTargetAngle, cameraJitterAmount * 0.35),
              offset: 1,
            },
          ],
          {
            duration: round,
            easing: 'cubic-bezier(.2,.72,.22,1)',
            fill: 'forwards',
          },
        )),
        cameraMotionAnimation.addEventListener(
          'finish',
          () => {
            ;(cameraPreviousAngle = cameraTargetAngle),
              (cameraDeviceBody.style.transform = formatCameraTiltTransform(
                cameraPreviousAngle,
                cameraJitterAmount * 0.35,
              )),
              cameraMotionAnimation?.cancel(),
              (cameraMotionAnimation = null)
            const cameraReturnDelayMs = Math.random() < 0.22 ? 180 + Math.random() * 260 : 680 + Math.random() * 1500
            cameraMotionTimeoutId = window.setTimeout(cameraTiltTick, cameraReturnDelayMs)
          },
          {
            once: true,
          },
        )
    }
  !cameraInteractionConfig &&
    !window.matchMedia?.('(prefers-reduced-motion: reduce)').matches &&
    (cameraMotionTimeoutId = window.setTimeout(cameraTiltTick, 620))
  const cameraPreviewStage = document.createElement('div')
  ;(cameraPreviewStage.className = 'hb-camera-preview-stage'), cameraPreviewStage.classList.add('is-connecting')
  const cameraRevealVeilIcon = document.createElement('i')
  ;(cameraRevealVeilIcon.className = 'hb-camera-preview-reveal-veil'),
    cameraRevealVeilIcon.setAttribute('aria-hidden', 'true')
  const cameraScanLineIcon = document.createElement('i')
  ;(cameraScanLineIcon.className = 'hb-camera-preview-scan-line'),
    cameraScanLineIcon.setAttribute('aria-hidden', 'true'),
    cameraPreviewStage.append(cameraRevealVeilIcon, cameraScanLineIcon)
  // 画面比例：与原版一致，只有 3D 摄像头显式选了「压缩 16:9」才按 16:9 拉伸；其余（默认「原始比例」）保持视频本身比例，普通 camera 组件仍按 16:9。
  const hasLiveVideo = !!cameraInteractionConfig,
    isContainRatio = hasLiveVideo && cameraComponent.properties?.fit !== 'fill',
    isMediaVisible = cameraComponent.properties?.mediaVisible !== false
  cameraPreviewStage.classList.toggle('is-16-9', !isContainRatio),
    cameraPreviewStage.classList.toggle('media-hidden', !isMediaVisible)
  const cameraCleanupCallbacks: any = []
  let isCameraReady = false
  /** 声音控制器。声明必须早于 handleCameraReady —— 回调里会引用它。 */
  let cameraAudio: CameraAudioHandle | null = null
  const handleCameraReady = () => {
      cameraAudio?.setReady(true),
        isCameraReady ||
          ((isCameraReady = true),
          (cameraPreviewStatus.textContent = '实时画面'),
          cameraPreviewStatus.classList.remove('is-connecting', 'is-unavailable'),
          cameraPreviewStatus.classList.add('is-live'),
          cameraDeviceVisualSection.classList.remove('is-unavailable'),
          cameraDeviceVisualSection.classList.add('is-live'),
          cameraPreviewStage.classList.remove('is-connecting', 'is-unavailable', 'is-revealing'),
          cameraPreviewStage.classList.add('is-ready'))
    },
    handleCameraUnavailable = () => {
      cameraAudio?.setReady(false),
        (cameraPreviewStatus.textContent = '画面不可用'),
        cameraPreviewStatus.classList.remove('is-connecting', 'is-live'),
        cameraPreviewStatus.classList.add('is-unavailable'),
        cameraDeviceVisualSection.classList.remove('is-live'),
        cameraDeviceVisualSection.classList.add('is-unavailable'),
        cameraPreviewStage.classList.remove('is-connecting', 'is-revealing'),
        cameraPreviewStage.classList.add('is-unavailable')
    }
  const secondCameraSource = cameraInteractionConfig?.secondSource
  const hasSecondCameraSource = !!secondCameraSource && hasLiveVideo
  let cameraMediaRatio = isContainRatio ? cameraPreviewRatio(cameraEntityId) : 16 / 9
  const layoutCameraPreview = () => {
    if (cameraInteractionConfig) {
      ;(cameraPreviewStage.style.aspectRatio = String(cameraMediaRatio)), cameraPreviewDialog.resizeInteraction3d?.()
      return
    }
    const cameraPreviewMaxWidth = Math.max(280, self.container.clientWidth - 32),
      cameraPreviewMaxHeight = Math.max(180, Math.min(625, self.container.clientHeight - 88)),
      cameraPanelWidth = Math.min(760, cameraPreviewMaxWidth, cameraPreviewMaxHeight * cameraMediaRatio)
    ;(cameraPreviewDialog.style.width = Math.max(280, cameraPanelWidth) + 'px'),
      (cameraPreviewStage.style.aspectRatio = String(cameraMediaRatio)),
      (cameraPreviewStage.style.borderRadius = '16px')
  }
  const mountCameraPage = (page: number) => {
    const pageSource = page === 1 ? secondCameraSource : null
    const pageIsGo2rtc = pageSource
      ? pageSource.cameraSource === 'go2rtc'
      : cameraComponent.properties?.cameraSource === 'go2rtc'
    const pageEntityId = pageSource ? (pageIsGo2rtc ? '' : String(pageSource.entityId || '')) : cameraEntityId
    const pageGo2rtcUrl = pageSource ? (pageIsGo2rtc ? String(pageSource.go2rtcUrl || '').trim() : '') : cameraGo2rtcUrl
    const pageCleanups: Array<() => void> = []
    let isPageActive = true
    isCameraReady = false
    if (hasSecondCameraSource) {
      cameraAudio?.dispose()
      cameraAudio = null
      cameraPreviewStatus.textContent = '正在加载画面'
      cameraPreviewStatus.classList.remove('is-live', 'is-unavailable')
      cameraPreviewStatus.classList.add('is-connecting')
      cameraPreviewStage.classList.remove('is-ready', 'is-unavailable', 'is-suspended', 'is-revealing')
      cameraPreviewStage.classList.add('is-connecting')
      for (const stateKey of ['cameraError', 'cameraTransport', 'cameraHlsSource', 'cameraVisualState'])
        delete cameraPreviewStage.dataset[stateKey]
    }
    const cameraLoadingHint = document.createElement('span')
    cameraLoadingHint.textContent = '正在载入摄像头实时预览'
    cameraPreviewStage.append(cameraLoadingHint)
    const cameraMediaMount = mountCameraMedia({
        container: cameraPreviewStage,
        entityId: pageEntityId,
        label: cameraPreviewTitle.textContent,
        objectFit: isContainRatio ? 'contain' : 'fill',
        placeholder: cameraLoadingHint,
        lens: page + 1,
        onStateChange: (cameraVisualState: string) => {
          if (!isPageActive) return
          if (cameraVisualState === 'snapshot-stale') {
            isCameraReady = false
            cameraPreviewStatus.textContent = '快照刷新失败'
            cameraPreviewStatus.classList.remove('is-live')
            return
          }
          if (['connecting', 'reconnecting', 'suspended', 'paused'].includes(cameraVisualState)) {
            isCameraReady = false
            cameraPreviewStatus.textContent =
              cameraVisualState === 'paused'
                ? '画面已暂停'
                : cameraVisualState === 'suspended'
                  ? '后台已暂停'
                  : cameraVisualState === 'reconnecting'
                    ? '正在重连'
                    : '正在连接'
            cameraPreviewStatus.classList.remove('is-live', 'is-unavailable')
            cameraPreviewStatus.classList.toggle(
              'is-connecting',
              cameraVisualState !== 'suspended' && cameraVisualState !== 'paused',
            )
            cameraPreviewStage.classList.remove('is-live', 'is-unavailable')
            cameraPreviewStage.classList.toggle('is-suspended', cameraVisualState === 'suspended')
          }
        },
        onReady: () => {
          if (isPageActive) handleCameraReady()
        },
        onUnavailable: () => {
          if (isPageActive) handleCameraUnavailable()
        },
        // 视频元素一建好就绑定声音控制器；音轨探测结果随后通过 setMedia 回填。
        onVideoReady: (videoElement: HTMLVideoElement) => {
          if (!isPageActive) return
          cameraAudio = createCameraAudio({
            video: videoElement,
            isCurrent: () => isPageActive && cameraPreviewDialog.isConnected,
            onError: () => {
              // 文案：把「怎么办」一起说出来，否则用户只会反复点同一个按钮。
              if (cameraPreviewDialog.isConnected)
                cameraPreviewStatus.textContent = '摄像头声音未能开启，请再次点击声音按钮。'
            },
          })
          mountCameraAudioButton({
            host: cameraPreviewHeading,
            audio: cameraAudio,
            cleanup: (register: () => void) => pageCleanups.push(register),
          })
        },
        onAudioAvailability: (supported: boolean, hasAudio: boolean | null) => {
          cameraAudio?.setMedia(supported, hasAudio)
        },
        go2rtcUrl: pageGo2rtcUrl,
        // 显式传入优先：3D 场景里 componentId 是 interaction3d 组件、cameraId 是标记 id。
        projectId: cameraPreviewProjectId || self.document?.projectId || '',
        componentId: cameraPreviewComponentId || cameraComponent.id || '',
        cameraId: cameraPreviewCameraId || '',
        cleanup: (cleanupRegistration: any) => {
          pageCleanups.push(cleanupRegistration)
        },
      }),
      syncCameraMediaSize = (mediaWidth: any, mediaHeight: any) => {
        // 「压缩 16:9」不跟随视频原始比例，固定 16:9。
        !isPageActive ||
          !isContainRatio ||
          !Number.isFinite(mediaWidth) ||
          !Number.isFinite(mediaHeight) ||
          mediaWidth <= 0 ||
          mediaHeight <= 0 ||
          ((cameraMediaRatio = mediaWidth / mediaHeight),
          cameraPreviewRatio(pageEntityId || cameraEntityId, cameraMediaRatio),
          layoutCameraPreview())
      },
      handleVideoMetadata = () =>
        syncCameraMediaSize(cameraMediaMount.video.videoWidth, cameraMediaMount.video.videoHeight),
      handleImageLoad = () =>
        syncCameraMediaSize(cameraMediaMount.image.naturalWidth, cameraMediaMount.image.naturalHeight)
    cameraMediaMount.video.addEventListener('loadedmetadata', handleVideoMetadata),
      cameraMediaMount.video.addEventListener('resize', handleVideoMetadata),
      cameraMediaMount.image.addEventListener('load', handleImageLoad),
      pageCleanups.push(() => cameraMediaMount.video.removeEventListener('loadedmetadata', handleVideoMetadata)),
      pageCleanups.push(() => cameraMediaMount.video.removeEventListener('resize', handleVideoMetadata)),
      pageCleanups.push(() => cameraMediaMount.image.removeEventListener('load', handleImageLoad)),
      pageCleanups.push(() => {
        cameraMediaMount.video.remove()
        cameraMediaMount.image.remove()
        cameraLoadingHint.remove()
      })
    return () => {
      if (!isPageActive) return
      isPageActive = false
      for (const cleanupFn of pageCleanups.splice(0)) cleanupFn()
      cameraAudio?.dispose()
      cameraAudio = null
    }
  }
  if (isMediaVisible && !isCameraPreview) {
    if (hasSecondCameraSource) {
      cameraCleanupCallbacks.push(
        mountCameraPages(cameraPreviewStage, (page) => {
          const disposePage = mountCameraPage(page)
          return disposePage
        }),
      )
    } else {
      cameraCleanupCallbacks.push(mountCameraPage(0))
    }
  } else {
    if (isCameraPreview) {
      ;(cameraPreviewStatus.textContent = '预览模式'),
        cameraPreviewStatus.classList.remove('is-connecting'),
        cameraPreviewStage.classList.remove('is-connecting'),
        cameraPreviewStage.classList.add('is-ready')
      const cameraPreviewModeHint = document.createElement('span')
      ;(cameraPreviewModeHint.textContent = '预览模式不获取摄像头实时画面'),
        cameraPreviewStage.append(cameraPreviewModeHint)
    } else {
      ;(cameraPreviewStatus.textContent = '画面已隐藏'),
        cameraPreviewStatus.classList.remove('is-connecting'),
        cameraPreviewStage.classList.remove('is-connecting'),
        cameraPreviewStage.classList.add('is-ready')
      const cameraHiddenHint = document.createElement('span')
      ;(cameraHiddenHint.textContent = '摄像头画面已隐藏'), cameraPreviewStage.append(cameraHiddenHint)
    }
  }
  window.addEventListener('resize', layoutCameraPreview),
    cameraCleanupCallbacks.push(() => window.removeEventListener('resize', layoutCameraPreview)),
    layoutCameraPreview(),
    cameraPreviewCard.append(
      cameraPreviewHeading,
      ...(cameraInteractionConfig ? [] : [cameraDeviceVisualSection]),
      cameraPreviewStage,
    ),
    cameraInteractionConfig?.extrasHost &&
      (cameraPreviewCard.classList.add('has-3d-extras'), cameraPreviewCard.append(cameraInteractionConfig.extrasHost)),
    cameraPreviewDialog.append(cameraPreviewCard)
  const cameraPreviewOverlay = document.createElement('div')
  if (
    ((cameraPreviewOverlay.className =
      'hb-renderer-runtime-dialog-layer' + (self.options.editable ? '' : ' hb-runtime-no-select')),
    (cameraPreviewOverlay.tabIndex = -1),
    (cameraPreviewOverlay.dataset.runtimeDialogTheme = weatherSceneStyle(self.document, self.page)),
    cameraPreviewOverlay.append(cameraPreviewDialog),
    self.container.append(cameraPreviewOverlay),
    (self.detailsDialog = cameraPreviewDialog),
    cameraInteractionConfig)
  ) {
    cameraPreviewOverlay.classList.add('i3d-vacuum-dialog-layer'),
      cameraPreviewDialog.classList.add('i3d-vacuum-details', 'i3d-camera-details')
    const container = cameraInteractionConfig.root || self.container
    container.append(cameraPreviewOverlay),
      cameraPreviewDialog.style.setProperty(
        '--i3d-panel-opacity',
        String(
          Math.max(
            0,
            Math.min(
              100,
              Number.isFinite(cameraInteractionConfig.popupOpacity) ? cameraInteractionConfig.popupOpacity : 74,
            ),
          ) / 100,
        ),
      )
    let cameraDragOverride: { x: number; y: number } | null = null,
      cameraDragMetrics: PopupLayoutDragMetrics | null = null
    const resizeCameraPreview = () => {
      const cameraPresentationLayout = cameraInteractionConfig.getPresentationLayout?.(),
        hasFixedUiLayout =
          cameraPresentationLayout?.fixedUi === true &&
          cameraPresentationLayout?.sourceWidth > 0 &&
          cameraPresentationLayout?.sourceHeight > 0,
        sourceWidth = hasFixedUiLayout
          ? cameraPresentationLayout.sourceWidth
          : cameraPresentationLayout?.width > 0
            ? cameraPresentationLayout.width
            : container.clientWidth,
        sourceHeight = hasFixedUiLayout
          ? cameraPresentationLayout.sourceHeight
          : cameraPresentationLayout?.height > 0
            ? cameraPresentationLayout.height
            : container.clientHeight,
        layoutScaleX = container.clientWidth / Math.max(1, sourceWidth),
        layoutScaleY = container.clientHeight / Math.max(1, sourceHeight),
        measureCameraPopup = () =>
          Math.ceil(
            parseFloat(window.getComputedStyle?.(cameraPreviewHeading)?.height) ||
              cameraPreviewHeading.offsetHeight ||
              58,
          )
      let cameraPopupLayout = cameraPopupLayoutImpl(sourceWidth, sourceHeight, cameraMediaRatio, measureCameraPopup())
      ;(cameraPreviewDialog.style.width = cameraPopupLayout.panelWidth + 'px'),
        (cameraPopupLayout = cameraPopupLayoutImpl(sourceWidth, sourceHeight, cameraMediaRatio, measureCameraPopup()))
      const { panelWidth: popupPanelWidth, mediaHeight: popupMediaHeight, top: popupTopOffset } = cameraPopupLayout,
        cameraBasePanelHeight = popupMediaHeight + measureCameraPopup() + 26,
        cameraExtrasHost = cameraInteractionConfig.extrasHost,
        cameraBasePopupSettings = cameraInteractionConfig.getPopupLayout?.()
      if (
        cameraDragOverride &&
        cameraBasePopupSettings &&
        cameraBasePopupSettings.custom !== false &&
        Math.round(Number(cameraBasePopupSettings.x)) === cameraDragOverride.x &&
        Math.round(Number(cameraBasePopupSettings.y)) === cameraDragOverride.y
      )
        cameraDragOverride = null
      const cameraPopupSettings = cameraDragOverride
          ? {
              ...(cameraBasePopupSettings || {}),
              custom: true,
              x: cameraDragOverride.x,
              y: cameraDragOverride.y,
            }
          : cameraBasePopupSettings,
        cameraPopupPlacement = popupPlacement({
          width: sourceWidth,
          height: sourceHeight,
          panelWidth: popupPanelWidth,
          panelHeight: cameraBasePanelHeight + (cameraExtrasHost?.firstElementChild?.offsetHeight || 0),
          minContentHeight: cameraBasePanelHeight,
          defaultScale: 2,
          defaultTop: hasFixedUiLayout ? cameraPopupLayout.top : popupTopOffset,
          settings: cameraPopupSettings,
          fitContent: true,
        }),
        popupTopPx = cameraPopupPlacement.top * layoutScaleY
      ;(cameraPreviewDialog.style.width = popupPanelWidth + 'px'),
        (cameraPreviewStage.style.height = popupMediaHeight + 'px')
      if (cameraExtrasHost) {
        const extrasMaxHeight = cameraPopupPlacement.maxHeight - cameraBasePanelHeight,
          scrollWholeCard = extrasMaxHeight < 56
        cameraPreviewCard.classList.toggle('scroll-whole-card', scrollWholeCard)
        cameraPreviewCard.style.maxHeight = Math.max(1, cameraPopupPlacement.maxHeight - 26) + 'px'
        cameraExtrasHost.style.maxHeight = scrollWholeCard ? 'none' : extrasMaxHeight + 'px'
      }
      ;(cameraPreviewDialog.style.top = popupTopPx + 'px'),
        (cameraPreviewDialog.style.right = cameraPopupPlacement.right * layoutScaleX + 'px'),
        (cameraPreviewDialog.style.transform =
          'scale(' + cameraPopupPlacement.scale * layoutScaleX + ',' + cameraPopupPlacement.scale * layoutScaleY + ')')
      const containerRect = container.getBoundingClientRect?.(),
        runtimeScaleRatio =
          containerRect?.width > 0 && container.clientWidth > 0 ? containerRect.width / container.clientWidth : 1,
        controlScale = cameraPopupPlacement.scale * layoutScaleX * runtimeScaleRatio
      cameraPreviewDialog.style.setProperty('--hb-camera-control-scale', String(controlScale > 0 ? controlScale : 1)),
        (cameraPreviewDialog.style.maxHeight = cameraPopupPlacement.maxHeight + 'px')
      cameraDragMetrics = {
        width: sourceWidth,
        height: sourceHeight,
        margin: cameraPopupPlacement.margin,
        scaledWidth: cameraPopupPlacement.width,
        scaledHeight: cameraPopupPlacement.height,
        left: cameraPopupPlacement.left,
        top: cameraPopupPlacement.top,
        cssScaleX: layoutScaleX,
        cssScaleY: layoutScaleY,
        clientScaleX: layoutScaleX * runtimeScaleRatio,
        clientScaleY: layoutScaleY * runtimeScaleRatio,
      }
    }
    cameraPreviewDialog.resizeInteraction3d = resizeCameraPreview
    const resizeObserver = new ResizeObserver(resizeCameraPreview)
    resizeObserver.observe(container),
      resizeObserver.observe(cameraPreviewHeading),
      cameraInteractionConfig.extrasHost?.firstElementChild &&
        resizeObserver.observe(cameraInteractionConfig.extrasHost.firstElementChild),
      cameraCleanupCallbacks.push(() => resizeObserver.disconnect())
    if (
      cameraInteractionConfig.popupLayoutEditing === true &&
      typeof cameraInteractionConfig.onPopupPositionChange === 'function'
    ) {
      cameraPreviewCard.classList.add('is-popup-draggable')
      cameraCleanupCallbacks.push(
        attachPopupLayoutDrag({
          surfaces: [cameraPreviewCard, cameraPreviewHeading],
          isEnabled: () =>
            cameraInteractionConfig.popupLayoutEditing === true &&
            typeof cameraInteractionConfig.onPopupPositionChange === 'function',
          getMetrics: () => cameraDragMetrics,
          applyPosition: (left, top, metrics) => {
            cameraPreviewDialog.style.top = top * metrics.cssScaleY + 'px'
            cameraPreviewDialog.style.right = (metrics.width - left - metrics.scaledWidth) * metrics.cssScaleX + 'px'
          },
          onPreview: (x, y) => {
            cameraDragOverride = { x, y }
          },
          onChange: (x, y, final) => {
            cameraDragOverride = { x, y }
            cameraInteractionConfig.onPopupPositionChange({ x, y }, final)
          },
          onDraggingChange: (dragging, moved) => {
            cameraPreviewCard.classList.toggle('is-popup-dragging', dragging)
            if (!dragging && !moved && cameraDragOverride) {
              cameraDragOverride = null
              resizeCameraPreview()
            }
          },
        }),
      )
    }
    resizeCameraPreview()
  } else self.registerRuntimeDialogScale(cameraPreviewOverlay, cameraPreviewDialog, 760, 680)
  if (!cameraInteractionConfig) {
    cameraPreviewCloseButton.addEventListener('click', () => cameraPreviewDialog.close())
  }
  self.bindRuntimeDialogOutsideDismiss(cameraPreviewOverlay, cameraPreviewDialog, cameraPreviewCard),
    bindRuntimeDialogEscape(cameraPreviewDialog, () => cameraPreviewDialog.close()),
    cameraPreviewDialog.addEventListener(
      'close',
      () => {
        window.clearTimeout(cameraMotionTimeoutId), cameraMotionAnimation?.cancel()
        for (const cleanupFn of cameraCleanupCallbacks.splice(0)) cleanupFn()
        self.clearRuntimeDialogScale(cameraPreviewDialog),
          self.detailsDialog === cameraPreviewDialog && (self.detailsDialog = null),
          cameraPreviewOverlay.remove()
      },
      {
        once: true,
      },
    ),
    showRuntimeDialog(cameraPreviewDialog),
    cameraPreviewDialog.resizeInteraction3d?.()
}

export function createWaterHeaterExtensionControls(
  this: PanelRenderer,
  primaryEntityId: any,
  {
    component: componentRecord = null,
    interactive: createWaterHeaterExtensionControlsIsInteractive = true,
    excludedEntityIds: excludedEntityIdsInput = [],
  }: any = {},
): ComponentControllerElement | null {
  const relatedPopupEntities = componentRecord
      ? relatedPopupContext(componentRecord, this.entityMetadata, this.deviceMetadata, this.states)
      : null,
    selectedRelatedEntities = componentRecord
      ? selectedRelatedEntitiesImpl(componentRecord, this.entityMetadata, this.deviceMetadata, this.states)
      : null,
    excludedEntityIdSet = new Set(excludedEntityIdsInput),
    relatedEntityControls = (
      selectedRelatedEntities === null
        ? relatedWaterHeaterEntities(this.entityMetadata, primaryEntityId)
        : selectedRelatedEntities
    ).filter((relatedEntityControl) => !excludedEntityIdSet.has(relatedEntityControl.entityId)),
    primaryEntity = relatedPopupEntities?.primary || this.entityMetadata.get(primaryEntityId)
  if (!relatedEntityControls.length) return null
  const waterHeaterExtensionSection: ComponentControllerElement = document.createElement('section')
  ;(waterHeaterExtensionSection.className =
    'hb-related-entity-extensions hb-water-heater-extensions' +
    (relatedPopupEntities?.deviceType ? ' is-' + relatedPopupEntities.deviceType : '')),
    (waterHeaterExtensionSection.dataset.controlSource =
      selectedRelatedEntities === null ? 'automatic-device' : 'user-selected')
  const stateHandlersByEntityId = new Map(),
    resolveEntityState = (stateEntityId: any) => {
      const resolvedEntityState = this.states.get(stateEntityId)
      return (
        resolvedEntityState?.newState ||
        resolvedEntityState || {
          entityId: stateEntityId,
          state: 'unknown',
          attributes: {} as Record<string, any>,
        }
      )
    },
    registerStateHandler = (createWaterHeaterExtensionControlsHandledEntityId: any, registeredStateHandler: any) => {
      stateHandlersByEntityId.has(createWaterHeaterExtensionControlsHandledEntityId) ||
        stateHandlersByEntityId.set(createWaterHeaterExtensionControlsHandledEntityId, []),
        stateHandlersByEntityId.get(createWaterHeaterExtensionControlsHandledEntityId).push(registeredStateHandler)
    },
    extensionGrid = document.createElement('div')
  extensionGrid.className = 'hb-water-heater-extension-grid'
  for (const relatedEntity of relatedEntityControls) {
    const relatedEntityId = relatedEntity.entityId,
      controlEntityDomain = String(relatedEntity.domain || ''),
      entityLabel = relatedPopupEntities
        ? relatedEntityLabel(relatedPopupEntities, relatedEntity)
        : waterHeaterRelatedEntityLabel(primaryEntity, relatedEntity)
    if (['light', 'switch', 'input_boolean', 'fan'].includes(controlEntityDomain)) {
      const extensionToggleButton = document.createElement('button')
      ;(extensionToggleButton.type = 'button'), (extensionToggleButton.className = 'hb-water-heater-extension-toggle')
      const extensionToggleIcon = document.createElement('i')
      extensionToggleIcon.setAttribute('aria-hidden', 'true')
      const extensionToggleWrapper = document.createElement('span'),
        extensionToggleLabel = document.createElement('strong')
      extensionToggleLabel.textContent = entityLabel
      const extensionToggleStateLabel = document.createElement('small')
      extensionToggleWrapper.append(extensionToggleLabel, extensionToggleStateLabel),
        extensionToggleButton.append(extensionToggleIcon, extensionToggleWrapper)
      let relatedEntityState = resolveEntityState(relatedEntityId),
        isToggleBusy = false
      const syncExtensionToggle = (nextToggleState = relatedEntityState) => {
        relatedEntityState = nextToggleState || relatedEntityState
        const entityStateText = String(relatedEntityState?.state || '').toLowerCase(),
          isEntityUnavailable = ['unknown', 'unavailable'].includes(entityStateText),
          isEntityOn = entityStateText === 'on'
        extensionToggleButton.classList.toggle('is-on', isEntityOn && !isEntityUnavailable),
          extensionToggleButton.classList.toggle('is-unavailable', isEntityUnavailable),
          (extensionToggleButton.disabled =
            !createWaterHeaterExtensionControlsIsInteractive || isToggleBusy || isEntityUnavailable),
          extensionToggleButton.setAttribute('aria-pressed', String(isEntityOn)),
          extensionToggleButton.setAttribute('aria-busy', String(isToggleBusy)),
          (extensionToggleStateLabel.textContent = isEntityUnavailable ? '不可用' : isEntityOn ? '已开启' : '已关闭')
      }
      extensionToggleButton.addEventListener('click', async () => {
        if (
          !createWaterHeaterExtensionControlsIsInteractive ||
          isToggleBusy ||
          extensionToggleButton.classList.contains('is-unavailable')
        )
          return
        const confirmedEntityState = relatedEntityState,
          isNextStateOn = String(relatedEntityState?.state || '').toLowerCase() !== 'on'
        ;(isToggleBusy = true),
          syncExtensionToggle({
            ...(relatedEntityState || {}),
            state: isNextStateOn ? 'on' : 'off',
          })
        try {
          await this.callEntityService('homeassistant', 'toggle', relatedEntityId)
        } catch (toggleStateError: any) {
          syncExtensionToggle(confirmedEntityState), this.options.onError?.(toggleStateError)
        } finally {
          ;(isToggleBusy = false), syncExtensionToggle(relatedEntityState)
        }
      }),
        syncExtensionToggle(relatedEntityState),
        registerStateHandler(relatedEntityId, syncExtensionToggle),
        extensionGrid.append(extensionToggleButton)
    } else {
      if (['select', 'input_select'].includes(controlEntityDomain)) {
        const extensionSelectWrapper = domElement(document, 'div', 'hb-water-heater-extension-select')
        const extensionSelectLabel = document.createElement('span')
        ;(extensionSelectLabel.textContent = entityLabel), (extensionSelectLabel.title = entityLabel)
        const relatedSelectTriggerButton = uiButton(document, {
          className: 'hb-related-select-trigger',
          ariaLabel: entityLabel,
        })
        relatedSelectTriggerButton.setAttribute('aria-haspopup', 'listbox'),
          relatedSelectTriggerButton.setAttribute('aria-expanded', 'false')
        const relatedSelectValueLabel = document.createElement('span'),
          relatedSelectCaretIcon = document.createElement('i')
        relatedSelectCaretIcon.setAttribute('aria-hidden', 'true'),
          relatedSelectTriggerButton.append(relatedSelectValueLabel, relatedSelectCaretIcon)
        const relatedSelectMenu = document.createElement('div')
        ;(relatedSelectMenu.className = 'hb-related-select-menu'),
          (relatedSelectMenu.id =
            'hb-related-select-' +
            String(this.renderNamespace || 'runtime').replace(/[^a-z0-9_-]/gi, '-') +
            '-' +
            relatedEntityId.replace(/[^a-z0-9_-]/gi, '-')),
          relatedSelectMenu.setAttribute('role', 'listbox'),
          relatedSelectMenu.setAttribute('popover', 'auto'),
          (relatedSelectMenu.hidden = true),
          relatedSelectTriggerButton.setAttribute('aria-controls', relatedSelectMenu.id)
        let selectEntityState = resolveEntityState(relatedEntityId),
          selectStateValue = String(selectEntityState?.state || ''),
          isSelectBusy = false,
          cachedOptionsSignature = '',
          relatedEntityOptions: any = []
        const bathHeaterLabelOptions = {
            entityId: relatedEntityId,
            entityMetadata: this.entityMetadata,
            entityTranslations: this.entityTranslations,
            attributes: ['options', 'option'],
          },
          relatedOptionLabel = (optionDisplayValue: any) =>
            relatedPopupEntities?.deviceType === 'bath-heater'
              ? climateModeLabel(optionDisplayValue, 'bath-heater', bathHeaterLabelOptions)
              : String(optionDisplayValue || ''),
          isRelatedMenuVisible = () => {
            try {
              return relatedSelectMenu.matches(':popover-open')
            } catch {
              return relatedSelectMenu.dataset.open === 'true'
            }
          },
          positionRelatedMenu = () => {
            if (!isRelatedMenuVisible() && relatedSelectMenu.hidden) return
            const relatedTriggerBounds = relatedSelectTriggerButton.getBoundingClientRect(),
              viewportWidth = window.innerWidth,
              viewportHeight = window.innerHeight,
              relatedMenuWidth = Math.min(Math.max(relatedTriggerBounds.width, 132), Math.max(132, viewportWidth - 16))
            ;(relatedSelectMenu.style.width = relatedMenuWidth + 'px'),
              (relatedSelectMenu.style.maxHeight = Math.min(216, Math.max(88, viewportHeight - 16)) + 'px')
            const relatedMenuHeight = Math.min(relatedSelectMenu.scrollHeight || 0, 216),
              relatedSpaceBelow = viewportHeight - relatedTriggerBounds.bottom - 8,
              relatedSpaceAbove = relatedTriggerBounds.top - 8,
              relatedMenuTop =
                relatedSpaceBelow < Math.min(relatedMenuHeight, 140) && relatedSpaceAbove > relatedSpaceBelow
                  ? Math.max(8, relatedTriggerBounds.top - relatedMenuHeight - 4)
                  : Math.min(viewportHeight - relatedMenuHeight - 8, relatedTriggerBounds.bottom + 4)
            ;(relatedSelectMenu.style.left =
              Math.max(8, Math.min(relatedTriggerBounds.left, viewportWidth - relatedMenuWidth - 8)) + 'px'),
              (relatedSelectMenu.style.top = Math.max(8, relatedMenuTop) + 'px')
          },
          openRelatedMenu = () => {
            isRelatedMenuVisible() &&
              typeof relatedSelectMenu.hidePopover == 'function' &&
              relatedSelectMenu.hidePopover(),
              (relatedSelectMenu.hidden = true),
              (relatedSelectMenu.dataset.open = 'false'),
              relatedSelectTriggerButton.setAttribute('aria-expanded', 'false')
          },
          closeRelatedMenu = (shouldFocusRelatedTrigger = false) => {
            relatedSelectTriggerButton.disabled ||
              ((relatedSelectMenu.hidden = false),
              typeof relatedSelectMenu.showPopover == 'function'
                ? relatedSelectMenu.showPopover()
                : (relatedSelectMenu.dataset.open = 'true'),
              relatedSelectTriggerButton.setAttribute('aria-expanded', 'true'),
              positionRelatedMenu(),
              shouldFocusRelatedTrigger &&
                (
                  relatedSelectMenu.querySelector<HTMLElement>('[aria-selected="true"]') ||
                  relatedSelectMenu.querySelector<HTMLElement>('[role="option"]')
                )?.focus())
          },
          selectRelatedOption = async (optionStateValue: any) => {
            if (!createWaterHeaterExtensionControlsIsInteractive || isSelectBusy || !optionStateValue) return
            const previousSelectState = selectEntityState
            ;(isSelectBusy = true),
              openRelatedMenu(),
              syncRelatedSelect({
                ...(selectEntityState || {}),
                state: optionStateValue,
                attributes: {
                  ...(selectEntityState?.attributes || {}),
                  options: relatedEntityOptions,
                },
              })
            try {
              const selectService = relatedEntitySelectService(controlEntityDomain)
              if (!selectService) throw new Error('实体 ' + relatedEntityId + ' 不支持选项服务。')
              await this.callEntityService(selectService.domain, selectService.service, relatedEntityId, {
                option: optionStateValue,
              }),
                (selectStateValue = optionStateValue)
            } catch (selectServiceError: any) {
              syncRelatedSelect(previousSelectState), this.options.onError?.(selectServiceError)
            } finally {
              ;(isSelectBusy = false), syncRelatedSelect(selectEntityState)
            }
          },
          renderRelatedOptions = (optionEntries: any, selectedOptionValue: any) => {
            relatedSelectMenu.replaceChildren(
              ...optionEntries.map((optionEntry: any) => {
                const relatedSelectOptionButton = document.createElement('button')
                ;(relatedSelectOptionButton.type = 'button'),
                  (relatedSelectOptionButton.className = 'hb-related-select-option'),
                  relatedSelectOptionButton.setAttribute('role', 'option'),
                  (relatedSelectOptionButton.dataset.value = optionEntry),
                  (relatedSelectOptionButton.textContent = relatedOptionLabel(optionEntry)),
                  (relatedSelectOptionButton.title = relatedSelectOptionButton.textContent)
                const isRelatedOptionActive = optionEntry === selectedOptionValue
                return (
                  relatedSelectOptionButton.classList.toggle('active', isRelatedOptionActive),
                  relatedSelectOptionButton.setAttribute('aria-selected', String(isRelatedOptionActive)),
                  relatedSelectOptionButton.addEventListener('click', () => selectRelatedOption(optionEntry)),
                  relatedSelectOptionButton
                )
              }),
            )
          },
          syncRelatedSelect = (nextSelectState = selectEntityState) => {
            selectEntityState = nextSelectState || selectEntityState
            const selectStateText = String(selectEntityState?.state || ''),
              availableOptions = relatedEntityOptionsImpl(relatedEntity, selectEntityState)
            relatedEntityOptions = availableOptions
            const stringify = JSON.stringify(availableOptions)
            if (stringify !== cachedOptionsSignature)
              (cachedOptionsSignature = stringify), renderRelatedOptions(availableOptions, selectStateText)
            else
              for (const relatedOptionElement of relatedSelectMenu.querySelectorAll<HTMLElement>('[role="option"]')) {
                const isRelatedOptionSelected = relatedOptionElement.dataset.value === selectStateText
                relatedOptionElement.classList.toggle('active', isRelatedOptionSelected),
                  relatedOptionElement.setAttribute('aria-selected', String(isRelatedOptionSelected))
              }
            selectStateText &&
              !['unknown', 'unavailable'].includes(selectStateText.toLowerCase()) &&
              (selectStateValue = selectStateText),
              (relatedSelectValueLabel.textContent = selectStateValue
                ? relatedOptionLabel(selectStateValue)
                : availableOptions.length
                  ? relatedOptionLabel(availableOptions[0])
                  : '无选项'),
              (relatedSelectValueLabel.title = relatedSelectValueLabel.textContent),
              (relatedSelectTriggerButton.disabled =
                !createWaterHeaterExtensionControlsIsInteractive ||
                isSelectBusy ||
                !availableOptions.length ||
                selectStateText.toLowerCase() === 'unavailable')
          }
        relatedSelectTriggerButton.addEventListener('click', () => {
          isRelatedMenuVisible() || relatedSelectMenu.dataset.open === 'true' ? openRelatedMenu() : closeRelatedMenu()
        }),
          relatedSelectTriggerButton.addEventListener('keydown', (relatedTriggerKeyEvent) => {
            ;['ArrowDown', 'ArrowUp', 'Enter', ' '].includes(relatedTriggerKeyEvent.key) &&
              (relatedTriggerKeyEvent.preventDefault(), closeRelatedMenu(true))
          }),
          relatedSelectMenu.addEventListener('keydown', (relatedMenuKeyEvent) => {
            const relatedMenuOptions = [...relatedSelectMenu.querySelectorAll<HTMLElement>('[role="option"]')],
              focusedRelatedOptionIndex = relatedMenuOptions.findIndex(
                (relatedOptionElement) => relatedOptionElement === document.activeElement,
              )
            if (relatedMenuKeyEvent.key === 'Escape')
              relatedMenuKeyEvent.preventDefault(),
                relatedMenuKeyEvent.stopPropagation(),
                openRelatedMenu(),
                relatedSelectTriggerButton.focus()
            else {
              if (relatedMenuKeyEvent.key === 'ArrowDown' || relatedMenuKeyEvent.key === 'ArrowUp') {
                relatedMenuKeyEvent.preventDefault()
                const relatedKeyDirection = relatedMenuKeyEvent.key === 'ArrowDown' ? 1 : -1
                relatedMenuOptions[
                  (focusedRelatedOptionIndex + relatedKeyDirection + relatedMenuOptions.length) %
                    relatedMenuOptions.length
                ]?.focus()
              } else
                (relatedMenuKeyEvent.key === 'Enter' || relatedMenuKeyEvent.key === ' ') &&
                  (relatedMenuKeyEvent.preventDefault(), clickFocusedElement())
            }
          }),
          relatedSelectMenu.addEventListener('toggle', (relatedToggleEvent) => {
            const isRelatedMenuExpanded = relatedToggleEvent.newState === 'open'
            ;(relatedSelectMenu.hidden = !isRelatedMenuExpanded),
              (relatedSelectMenu.dataset.open = String(isRelatedMenuExpanded)),
              relatedSelectTriggerButton.setAttribute('aria-expanded', String(isRelatedMenuExpanded)),
              isRelatedMenuExpanded && positionRelatedMenu()
          }),
          extensionSelectWrapper.append(extensionSelectLabel, relatedSelectTriggerButton, relatedSelectMenu),
          syncRelatedSelect(selectEntityState),
          registerStateHandler(relatedEntityId, syncRelatedSelect),
          extensionGrid.append(extensionSelectWrapper)
      } else {
        if (['number', 'input_number'].includes(controlEntityDomain)) {
          const extensionNumberWrapper = domElement(document, 'div', 'hb-water-heater-extension-number')
          const extensionNumberLabel = domElement(document, 'span', null, entityLabel)
          const extensionNumberControlsBox = document.createElement('span'),
            decrementButton = document.createElement('button')
          ;(decrementButton.type = 'button'), (decrementButton.textContent = '−')
          const numberValueBadge = document.createElement('output'),
            incrementButton = document.createElement('button')
          ;(incrementButton.type = 'button'),
            (incrementButton.textContent = '+'),
            extensionNumberControlsBox.append(decrementButton, numberValueBadge, incrementButton),
            extensionNumberWrapper.append(extensionNumberLabel, extensionNumberControlsBox)
          let numberEntityState = resolveEntityState(relatedEntityId),
            numberValue = Number(numberEntityState?.state),
            isNumberBusy = false
          const resolveNumberCapabilities = () => {
              const numberAttributes = numberEntityState?.attributes || {},
                numberMinimum = Number(numberAttributes.min),
                numberMaximum = Number(numberAttributes.max),
                numberStep = Math.max(0.001, Number(numberAttributes.step) || 1)
              return {
                minimum: Number.isFinite(numberMinimum) ? numberMinimum : 0,
                maximum: Number.isFinite(numberMaximum) ? numberMaximum : 100,
                step: numberStep,
              }
            },
            syncNumberState = (nextNumberState = numberEntityState) => {
              numberEntityState = nextNumberState || numberEntityState
              const currentNumberValue = Number(numberEntityState?.state),
                isNumberUnavailable =
                  !Number.isFinite(currentNumberValue) ||
                  ['unknown', 'unavailable'].includes(String(numberEntityState?.state || '').toLowerCase())
              isNumberUnavailable || (numberValue = currentNumberValue)
              const numberUnit = String(numberEntityState?.attributes?.unit_of_measurement || '')
              ;(numberValueBadge.textContent = isNumberUnavailable ? '--' : '' + currentNumberValue + numberUnit),
                (decrementButton.disabled =
                  !createWaterHeaterExtensionControlsIsInteractive || isNumberBusy || isNumberUnavailable),
                (incrementButton.disabled =
                  !createWaterHeaterExtensionControlsIsInteractive || isNumberBusy || isNumberUnavailable)
            },
            stepNumberValue = async (numberStepDirection: any) => {
              if (!createWaterHeaterExtensionControlsIsInteractive || isNumberBusy || !Number.isFinite(numberValue))
                return
              const { minimum: minimumValue, maximum: maximumValue, step: stepValue } = resolveNumberCapabilities(),
                numberStepDecimals = String(stepValue).split('.')[1]?.length || 0,
                nextNumberValue = Number(
                  Math.max(minimumValue, Math.min(maximumValue, numberValue + numberStepDirection * stepValue)).toFixed(
                    numberStepDecimals,
                  ),
                )
              if (nextNumberValue === numberValue) return
              const previousNumberState = numberEntityState
              ;(isNumberBusy = true),
                syncNumberState({
                  ...(numberEntityState || {}),
                  state: String(nextNumberValue),
                })
              try {
                await this.callEntityService(controlEntityDomain, 'set_value', relatedEntityId, {
                  value: nextNumberValue,
                }),
                  (numberValue = nextNumberValue)
              } catch (numberUpdateError: any) {
                syncNumberState(previousNumberState), this.options.onError?.(numberUpdateError)
              } finally {
                ;(isNumberBusy = false), syncNumberState(numberEntityState)
              }
            }
          decrementButton.addEventListener('click', () => stepNumberValue(-1)),
            incrementButton.addEventListener('click', () => stepNumberValue(1)),
            syncNumberState(numberEntityState),
            registerStateHandler(relatedEntityId, syncNumberState),
            extensionGrid.append(extensionNumberWrapper)
        } else {
          if (controlEntityDomain === 'button') {
            const extensionActionButton = document.createElement('button')
            ;(extensionActionButton.type = 'button'),
              (extensionActionButton.className = 'hb-water-heater-extension-action'),
              (extensionActionButton.textContent = entityLabel)
            let isActionBusy = false
            const syncActionButton = (actionEntityState: any) => {
              const isActionUnavailable = String(actionEntityState?.state || '').toLowerCase() === 'unavailable'
              extensionActionButton.disabled =
                !createWaterHeaterExtensionControlsIsInteractive || isActionBusy || isActionUnavailable
            }
            extensionActionButton.addEventListener('click', async () => {
              if (!createWaterHeaterExtensionControlsIsInteractive || isActionBusy || extensionActionButton.disabled)
                return
              if (relatedEntityNeedsConfirmation(relatedEntity)) {
                const accepted = await shellConfirm({
                  title: '确认执行',
                  message: '确认执行“' + entityLabel + '”吗？',
                  confirmLabel: '执行',
                  cancelLabel: '取消',
                  tone: 'warning',
                })
                if (!accepted) return
              }
              ;(isActionBusy = true), syncActionButton(resolveEntityState(relatedEntityId))
              try {
                await this.callEntityService('button', 'press', relatedEntityId)
              } catch (actionUpdateError: any) {
                this.options.onError?.(actionUpdateError)
              } finally {
                ;(isActionBusy = false), syncActionButton(resolveEntityState(relatedEntityId))
              }
            }),
              syncActionButton(resolveEntityState(relatedEntityId)),
              registerStateHandler(relatedEntityId, syncActionButton),
              extensionGrid.append(extensionActionButton)
          } else {
            if (['sensor', 'binary_sensor'].includes(controlEntityDomain)) {
              const readonlyValueRow = domElement(document, 'div', 'hb-water-heater-extension-readonly')
              const readonlyValueLabel = domElement(document, 'strong', null, entityLabel)
              const readonlyValueStateLabel = document.createElement('small'),
                syncReadonlyValue = (readonlyEntityState: any) => {
                  const readonlyStateValue = String(readonlyEntityState?.state || 'unknown'),
                    isReadonlyUnavailable = ['unknown', 'unavailable'].includes(readonlyStateValue.toLowerCase()),
                    readonlyUnit = String(readonlyEntityState?.attributes?.unit_of_measurement || '')
                  isReadonlyUnavailable
                    ? (readonlyValueStateLabel.textContent = '不可用')
                    : controlEntityDomain === 'binary_sensor'
                      ? (readonlyValueStateLabel.textContent = readonlyStateValue === 'on' ? '已触发' : '正常')
                      : (readonlyValueStateLabel.textContent =
                          '' + readonlyStateValue + (readonlyUnit ? ' ' + readonlyUnit : '')),
                    readonlyValueRow.classList.toggle('is-unavailable', isReadonlyUnavailable)
                }
              readonlyValueRow.append(readonlyValueLabel, readonlyValueStateLabel),
                syncReadonlyValue(resolveEntityState(relatedEntityId)),
                registerStateHandler(relatedEntityId, syncReadonlyValue),
                extensionGrid.append(readonlyValueRow)
            }
          }
        }
      }
    }
  }
  if (extensionGrid.childElementCount) {
    const extensionTitleLabel = document.createElement('strong')
    ;(extensionTitleLabel.className = 'hb-water-heater-extension-title'),
      (extensionTitleLabel.textContent = '扩展功能'),
      (waterHeaterExtensionSection.dataset.controlCount = String(extensionGrid.childElementCount)),
      (extensionGrid.dataset.controlCount = String(extensionGrid.childElementCount)),
      waterHeaterExtensionSection.append(extensionTitleLabel, extensionGrid)
  }
  return (
    (waterHeaterExtensionSection.stateHandlers = stateHandlersByEntityId),
    (waterHeaterExtensionSection.relatedEntityIds = relatedEntityControls.map(
      (relatedEntityEntry) => relatedEntityEntry.entityId,
    )),
    waterHeaterExtensionSection
  )
}
