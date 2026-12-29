/** 舞台灯光卡：主面板单灯控制与灯光组合面板的单灯卡片共用同一套 DOM 工厂。上游 `light-card.js` 移植：标题/状态/灯光模式菜单、灯具电源按钮与灯泡绘制、取色板、亮度/色温滑杆（输入时 3D 实时预览，提交时下发指令）、灯光预设与错误提示。 */
import { createLightColorPicker, createLightModeMenu, hsToRgbColor } from './light'
import { setValueTone } from '@/studio/runtime/devices/device/semantic-resolver'
import { syncHtmlRangeProgress } from '@/studio/shared/util/range-progress'
import { lightPresetEntries } from '../../core/stage/stage-shared'
import { buildLampDrawing } from '../../core/stage-device-visual'

export interface StageLightCardOptions {
  /** 卡片所在容器：主面板是 `lightPanelSection`，组合面板是 `.i3d-combination-card`。 */
  panel: HTMLElement
  element: (tagName: string, className?: string, text?: string) => HTMLElement
  current: () => any
  control: (serviceName: string, serviceValue: unknown) => void
  syncPanel: () => void
  lightPanelState: (item: any) => any
  lightPreview: {
    set: (entityId: any, command: any, value: any, isCommitted?: boolean) => any
    reject: (entityId: any, token: any) => void
  }
  wakeStage: () => void
  syncLightStates: (options?: { preview?: boolean }) => void
  renderedState: (item: any) => any
  moveFocusOut: (controls: HTMLElement, panel: HTMLElement) => void
  pending: Map<string, { entityId?: string }>
  editing: () => boolean
  source?: () => unknown
}

/** 灯光卡标题区（组合面板主卡片复用）：标题/状态 + 灯具按钮。 */
export function lightHeading(create: (tag: string, className?: string, text?: string) => HTMLElement) {
  const heading = create('header'),
    headingText = create('div', 'i3d-light-heading-text'),
    title = create('strong', '', '灯光'),
    status = create('p', 'i3d-device-status')
  headingText.append(title, status)
  const power = create('button', 'i3d-power') as HTMLButtonElement
  power.type = 'button'
  power.append(buildLampDrawing(power.ownerDocument))
  heading.append(headingText, power)
  return { heading, headingText, title, status, power }
}

/** 紧凑滑条（组合面板统一调光/调色温复用）。 */
export function lightSlider(
  create: (tag: string, className?: string, text?: string) => HTMLElement,
  label: string,
  key: 'temperature' | 'brightness',
  min: string,
  max: string,
) {
  const root = create('label', `i3d-slider i3d-${key} i3d-aligned-range`),
    name = create('span', '', label),
    value = create('output') as HTMLOutputElement,
    input = create('input') as HTMLInputElement
  input.name = `i3d-light-${key}`
  input.type = 'range'
  input.min = min
  input.max = max
  input.step = key === 'temperature' ? '10' : '1'
  input.classList.add('i3d-control-range')
  input.setAttribute('aria-label', label)
  const heading = create('div', 'i3d-slider-heading')
  heading.append(name, value)
  const legend = create('span', 'i3d-slider-legend')
  legend.append(
    create('small', '', key === 'temperature' ? '暖色' : '暗'),
    create('small', '', key === 'temperature' ? '冷色' : '亮'),
  )
  root.append(heading, input, legend)
  return {
    root,
    input,
    value,
    syncProgress: () => syncHtmlRangeProgress(input),
  }
}

/** 灯光状态对应的灯具颜色（暖色 ↔ 冷色插值 / 彩光取实际色）。 */
export function lampColor(lightState: any): string {
  const kelvinRatio = (Math.max(2000, Math.min(6500, Number(lightState.kelvin) || 3000)) - 2000) / 4500,
    warmColor = [255, 132, 42],
    coolColor = [172, 225, 255],
    rgb =
      lightState.colorMode === 'white'
        ? [255, 255, 255]
        : lightState.colorSupported &&
            !['color_temp', 'onoff', 'brightness', 'unknown'].includes(lightState.colorMode) &&
            lightState.colorHs
          ? lightState.colorRgb || hsToRgbColor(lightState.colorHs)
          : warmColor.map((channel, index) => Math.round(channel + (coolColor[index] - channel) * kelvinRatio))
  return `rgb(${rgb.join(',')})`
}

/** 刷新灯具按钮的开关/亮度/色温变量。 */
export function paintLamp(button: HTMLElement, lightState: any, label = '') {
  const available = lightState.available !== false,
    lampOn = available && lightState.on === true,
    brightnessPercent = Math.max(
      1,
      Math.min(100, Number(lightState.brightness) || (lightState.brightnessSupported ? 1 : 100)),
    ),
    kelvinRatio = (Math.max(2000, Math.min(6500, Number(lightState.kelvin) || 3000)) - 2000) / 4500
  button.classList.toggle('is-on', lampOn)
  button.classList.toggle('is-unavailable', !available)
  button.setAttribute('aria-pressed', String(lampOn))
  button.setAttribute(
    'aria-label',
    `${label || lightState.name}${available ? (lampOn ? '已开启，点击关闭' : '已关闭，点击开启') : '当前不可用'}`,
  )
  button.style.setProperty('--i3d-lamp-color', lampColor(lightState))
  button.style.setProperty(
    '--i3d-lamp-opacity',
    lampOn && brightnessPercent > 0 ? String(0.08 + (brightnessPercent / 100) * 0.92) : '0',
  )
  button.style.setProperty('--i3d-lamp-scale', String(0.62 + (brightnessPercent / 100) * 1.05))
  button.style.setProperty('--i3d-lamp-level', String(lampOn ? brightnessPercent / 100 : 0))
  button.style.setProperty('--i3d-lamp-temperature', String(kelvinRatio))
  return kelvinRatio
}

export function createStageLightCard({
  panel,
  element: create,
  current,
  control,
  syncPanel,
  lightPanelState,
  lightPreview,
  wakeStage,
  syncLightStates,
  renderedState,
  moveFocusOut,
  pending,
  editing,
  source = () => 0,
}: StageLightCardOptions) {
  let disposed = false,
    previewFrameId = 0,
    colorPreviewActive = false,
    colorPreview: { entityId: string; token: any } | null = null
  const cancelPreviewFrame = () => {
      previewFrameId && window.cancelAnimationFrame(previewFrameId)
      previewFrameId = 0
    },
    schedulePreviewFrame = () => {
      if (previewFrameId) return
      previewFrameId = window.requestAnimationFrame(() => {
        previewFrameId = 0
        if (disposed) return
        wakeStage()
        syncLightStates({ preview: true })
      })
    }
  const heading = create('header'),
    headingText = create('div', 'i3d-light-heading-text'),
    title = create('strong', '', '灯光'),
    status = create('p', 'i3d-device-status')
  headingText.append(title, status)
  const powerButton = create('button', 'i3d-power') as HTMLButtonElement
  powerButton.type = 'button'
  powerButton.append(buildLampDrawing(panel.ownerDocument))
  heading.append(headingText, powerButton)

  const modeMenu = createLightModeMenu(() => {
    if (!current()) return
    colorPicker.cancel()
    syncPanel()
  })
  headingText.append(modeMenu.root)

  const controls = create('div', 'i3d-light-controls')
  const colorPicker = createLightColorPicker({
    onPreview(previewColor: any) {
      const item = current()
      if (!item || editing() || !lightPanelState(item).available) return null
      const token = lightPreview.set(item.entityId, 'color', previewColor)
      colorPreviewActive = true
      colorPreview = token === undefined || token === null ? null : { entityId: item.entityId, token }
      wakeStage()
      syncLightStates({ preview: true })
      updateLampButtonVisual(lightPanelState(item))
      return token
    },
    onCommit(committedColor: any, previewToken: any) {
      colorPreviewActive = false
      const committedPreview = colorPreview
      colorPreview = null
      if (committedPreview) {
        lightPreview.reject(committedPreview.entityId, committedPreview.token)
        wakeStage()
        syncLightStates({ preview: true })
      } else if (previewToken !== null && previewToken !== undefined) {
        const item = current()
        if (item) {
          lightPreview.reject(item.entityId, previewToken)
          wakeStage()
          syncLightStates({ preview: true })
        }
      }
      void control('color', committedColor)
    },
    onCancel(cancelEntityId: any, cancelReason: any) {
      colorPreviewActive = false
      colorPreview = null
      lightPreview.reject(cancelEntityId, cancelReason)
      if (!disposed) {
        syncLightStates({ preview: true })
        syncPanel()
      }
    },
  })
  controls.append(colorPicker.root)

  function createSlider(
    sliderLabel: string,
    sliderKey: 'brightness' | 'temperature',
    sliderMin: string,
    sliderMax: string,
  ) {
    const field = create('label', `i3d-slider i3d-${sliderKey}`),
      name = create('span', '', sliderLabel),
      output = create('output') as HTMLOutputElement,
      input = create('input') as HTMLInputElement
    input.name = `i3d-light-${sliderKey}`
    input.type = 'range'
    input.min = sliderMin
    input.max = sliderMax
    input.step = sliderKey === 'temperature' ? '10' : '1'
    input.classList.add('i3d-control-range')
    input.setAttribute('aria-label', sliderLabel)
    const syncProgress = () => {
      // 轨道配色完全交给主题 CSS（stage.css / natural-theme.css）按进度变量渲染，避免内联渐变覆盖主题。
      syncHtmlRangeProgress(input)
    }
    const sliderHeading = create('div', 'i3d-slider-heading')
    sliderHeading.append(name, output)
    const legend = create('span', 'i3d-slider-legend')
    legend.append(
      create('small', '', sliderKey === 'temperature' ? '暖色' : '暗'),
      create('small', '', sliderKey === 'temperature' ? '冷色' : '亮'),
    )
    field.append(sliderHeading, input, legend)
    let previewSource = source(),
      activePreview: { entityId: string; token: any } | null = null
    const clearSliderPreview = () => {
      if (!activePreview) return false
      const { entityId, token } = activePreview
      activePreview = null
      lightPreview.reject(entityId, token)
      return true
    }
    const syncFromFocusedEntity = () => {
      if (clearSliderPreview() && !disposed) {
        const focusedItem = current()
        if (focusedItem) updateLampButtonVisual(lightPanelState(focusedItem))
        wakeStage()
        syncLightStates({ preview: true })
      }
      const item = current()
      if (!item) return
      // 指令在途时不抢写旧值，等实体回显后的 update() 统一回写。
      if ([...pending.values()].some((entry) => entry.entityId === item.entityId)) return
      const state = lightPanelState(item),
        rawValue = sliderKey === 'temperature' ? state.kelvin : state.brightness,
        displayedValue = sliderKey === 'brightness' && !state.on ? 0 : rawValue
      if (typeof displayedValue !== 'number') return
      if (String(input.value) !== String(displayedValue)) input.value = String(displayedValue)
      output.value =
        sliderKey === 'brightness' && !state.on ? '0%' : `${displayedValue}${sliderKey === 'temperature' ? ' K' : '%'}`
      syncProgress()
    }
    input.addEventListener('blur', syncFromFocusedEntity)
    const resolveServiceName = () => (sliderKey === 'brightness' && modeMenu.value === 'white' ? 'white' : sliderKey)
    input.addEventListener('input', () => {
      output.value = `${input.value}${sliderKey === 'temperature' ? ' K' : '%'}`
      syncProgress()
      const item = current()
      if (!item || editing() || !lightPanelState(item).available) return
      previewSource = source()
      const previewToken = lightPreview.set(item.entityId, resolveServiceName(), Number(input.value))
      activePreview =
        previewToken === undefined || previewToken === null ? null : { entityId: item.entityId, token: previewToken }
      // 拖动期间同步刷新右上角灯具图标（亮度光晕/色温变色），与 3D 预览保持同一帧节奏。
      updateLampButtonVisual(lightPanelState(item))
      // 拖动期间只做 3D 实时预览；用 rAF 合并高频 input，避免每帧重建面板或重复刷新整场灯光。
      schedulePreviewFrame()
    })
    input.addEventListener('change', () => {
      if (previewSource !== source()) return
      cancelPreviewFrame()
      const committedPreview = activePreview
      activePreview = null
      if (committedPreview) {
        lightPreview.reject(committedPreview.entityId, committedPreview.token)
        wakeStage()
        syncLightStates({ preview: true })
      }
      void control(resolveServiceName(), Number(input.value))
    })
    controls.append(field)
    return { root: field, input, value: output, syncProgress, cancelPreview: clearSliderPreview }
  }

  // 与主面板一致的排列：色温在前、亮度在后；预设按钮组兜底非彩光/非双滑杆灯具。
  const temperatureSlider = createSlider('色温', 'temperature', '2000', '6500'),
    brightnessSlider = createSlider('亮度', 'brightness', '1', '100'),
    presetsElement = create('div', 'i3d-light-presets')
  presetsElement.setAttribute('role', 'group')
  presetsElement.setAttribute('aria-label', '灯光预设')
  const presetRecords = lightPresetEntries.map((presetEntry) => {
    const presetButton = create('button', 'i3d-light-preset') as HTMLButtonElement
    presetButton.type = 'button'
    const presetDetail = create('small', '', `${presetEntry.brightness}%`)
    presetButton.append(create('strong', '', presetEntry.label), presetDetail)
    presetButton.addEventListener('click', () => void control('preset', presetEntry))
    presetsElement.append(presetButton)
    return { ...presetEntry, button: presetButton, detail: presetDetail }
  })
  controls.append(presetsElement)

  const error = create('p', 'i3d-control-error')
  error.setAttribute('role', 'status')

  powerButton.addEventListener('click', () => {
    const item = current()
    if (item) void control('power', !renderedState(item).on)
  })

  function updateLampButtonVisual(lightState: any) {
    const available = lightState.available !== false,
      lampOn = available && lightState.on === true,
      brightnessPercent = Math.max(
        1,
        Math.min(100, Number(lightState.brightness) || (lightState.brightnessSupported ? 1 : 100)),
      ),
      kelvinRatio = (Math.max(2000, Math.min(6500, Number(lightState.kelvin) || 3000)) - 2000) / 4500,
      warmColor = [255, 132, 42],
      coolColor = [172, 225, 255],
      lampColor =
        lightState.colorMode === 'white'
          ? [255, 255, 255]
          : lightState.colorSupported &&
              !['color_temp', 'onoff', 'brightness', 'unknown'].includes(lightState.colorMode) &&
              lightState.colorHs
            ? lightState.colorRgb || hsToRgbColor(lightState.colorHs)
            : warmColor.map((channel, index) => Math.round(channel + (coolColor[index] - channel) * kelvinRatio))
    powerButton.classList.toggle('is-on', lampOn)
    powerButton.classList.toggle('is-unavailable', !available)
    powerButton.setAttribute('aria-pressed', String(lampOn))
    powerButton.setAttribute(
      'aria-label',
      `${current()?.label || lightState.name}${available ? (lampOn ? '已开启，点击关闭' : '已关闭，点击开启') : '当前不可用'}`,
    )
    powerButton.style.setProperty('--i3d-lamp-color', `rgb(${lampColor.join(',')})`)
    powerButton.style.setProperty(
      '--i3d-lamp-opacity',
      lampOn && brightnessPercent > 0 ? String(0.08 + (brightnessPercent / 100) * 0.92) : '0',
    )
    powerButton.style.setProperty('--i3d-lamp-scale', String(0.62 + (brightnessPercent / 100) * 1.05))
    powerButton.style.setProperty('--i3d-lamp-level', String(lampOn ? brightnessPercent / 100 : 0))
    powerButton.style.setProperty('--i3d-lamp-temperature', String(kelvinRatio))
  }

  function update(): number {
    const item = current()
    if (!item) return 0
    const isEditing = editing(),
      lightState = lightPanelState(item)
    title.textContent = item.label || lightState.name
    status.textContent = item.entityId
      ? lightState.available
        ? lightState.on
          ? '已开启'
          : '已关闭'
        : '设备不可用'
      : '尚未绑定设备'
    setValueTone(
      status,
      !item.entityId || isEditing ? 'muted' : !lightState.available ? 'muted' : lightState.on ? 'active' : 'muted',
      'state',
    )
    title.title = title.textContent
    error.title = error.textContent
    updateLampButtonVisual(lightState)
    status.classList.toggle('is-on', lightState.available && lightState.on)

    const isCommandPending = [...pending.values()].some((entry) => entry.entityId === item.entityId),
      lampCommandPending = isCommandPending && lightState.available && !isEditing
    panel.classList.toggle('is-command-pending', lampCommandPending)
    panel.setAttribute('aria-busy', String(lampCommandPending))
    powerButton.classList.toggle('is-command-pending', lampCommandPending)
    powerButton.setAttribute('aria-busy', String(lampCommandPending))

    const hasControls = lightState.brightnessSupported || lightState.temperatureSupported || lightState.colorSupported,
      modes = {
        color: lightState.colorSupported,
        temperature: lightState.temperatureSupported,
        white: lightState.colorModes?.includes('white'),
      },
      computedMode =
        lightState.colorMode === 'white' && modes.white
          ? 'white'
          : lightState.colorMode === 'color_temp' && modes.temperature
            ? 'temperature'
            : modes.color
              ? 'color'
              : modes.temperature
                ? 'temperature'
                : modes.white
                  ? 'white'
                  : '',
      selectedMode =
        modeMenu.update({
          modes,
          value: computedMode,
          disabled: isEditing || !lightState.available,
          entity: item.entityId,
        }) || computedMode
    colorPicker.update({
      entityId: item.entityId,
      hs: lightState.colorHs,
      visible: lightState.colorSupported && selectedMode === 'color',
      enabled: !isEditing && lightState.available,
    })
    panel.classList.toggle('has-light-controls', hasControls)
    panel.classList.toggle('has-color-controls', lightState.colorSupported && selectedMode === 'color')
    panel.classList.toggle('has-error', !!error.textContent)
    if (isEditing || !lightState.available || !lightState.on) moveFocusOut(controls, panel)
    if (hasControls) controls.removeAttribute('inert')
    else {
      moveFocusOut(controls, panel)
      controls.setAttribute('inert', '')
    }
    controls.removeAttribute('aria-hidden')
    powerButton.disabled = isEditing || !lightState.available || isCommandPending
    brightnessSlider.input.min = lightState.on ? '1' : '0'
    brightnessSlider.input.max = '100'
    temperatureSlider.input.min = String(lightState.minimum)
    temperatureSlider.input.max = String(lightState.maximum)
    for (const [slider, isEnabled, sliderValue, unit] of [
      [brightnessSlider, lightState.brightnessSupported, lightState.brightness, '%'],
      [temperatureSlider, lightState.temperatureSupported && selectedMode === 'temperature', lightState.kelvin, ' K'],
    ] as Array<[ReturnType<typeof createSlider>, boolean, number | null, string]>) {
      slider.root.hidden = !isEnabled
      slider.input.disabled = isEditing || !lightState.available
      const isOffBrightness = slider === brightnessSlider && !lightState.on,
        displayedValue = isOffBrightness ? 0 : sliderValue,
        nextValue = displayedValue ?? (slider === brightnessSlider ? 100 : lightState.minimum)
      if (document.activeElement !== slider.input && Number(slider.input.value) !== nextValue) {
        slider.input.value = String(nextValue)
      }
      if (document.activeElement !== slider.input) {
        slider.value.value = isOffBrightness
          ? '0%'
          : sliderValue === null || sliderValue === undefined
            ? '—'
            : `${sliderValue}${unit}`
        slider.value.textContent = slider.value.value
      }
      setValueTone(
        slider.value,
        sliderValue === null || sliderValue === undefined
          ? 'muted'
          : !lightState.available
            ? 'muted'
            : lightState.on
              ? 'active'
              : 'neutral',
        'number',
      )
      slider.syncProgress()
    }
    presetsElement.hidden =
      (lightState.colorSupported && selectedMode !== 'temperature') ||
      (!lightState.brightnessSupported && !lightState.temperatureSupported)
    const controlRows = [
      ...(colorPicker.root.hidden ? [] : ['136px']),
      ...(temperatureSlider.root.hidden ? [] : ['minmax(56px,1fr)']),
      ...(brightnessSlider.root.hidden ? [] : ['minmax(56px,1fr)']),
      ...(presetsElement.hidden ? [] : ['auto']),
    ]
    controls.style.setProperty('--i3d-light-control-rows', controlRows.join(' ') || 'none')
    const controlsHeight =
      (colorPicker.root.hidden ? 0 : 144) +
      (temperatureSlider.root.hidden ? 0 : 80) +
      (brightnessSlider.root.hidden ? 0 : 80) +
      (presetsElement.hidden ? 0 : 80)
    panel.style.setProperty('--i3d-light-panel-height', `${160 + controlsHeight}px`)
    for (const preset of presetRecords) {
      const presetKelvin = Math.round(
          lightState.minimum + ((lightState.maximum - lightState.minimum) * preset.temperaturePercent) / 100,
        ),
        isPresetActive =
          lightState.on &&
          (!lightState.brightnessSupported || Math.abs(lightState.brightness - preset.brightness) <= 4) &&
          (!lightState.temperatureSupported ||
            Math.abs(lightState.kelvin - presetKelvin) <=
              Math.max(50, (lightState.maximum - lightState.minimum) * 0.06))
      preset.button.disabled = Boolean(isEditing || !lightState.available || presetsElement.hidden)
      preset.button.classList.toggle('is-active', isPresetActive)
      preset.button.setAttribute('aria-pressed', String(isPresetActive))
      preset.detail.textContent = lightState.brightnessSupported ? `${preset.brightness}%` : '开启'
      setValueTone(
        preset.detail,
        !lightState.available ? 'muted' : isPresetActive ? 'active' : 'muted',
        lightState.brightnessSupported ? 'number' : 'state',
      )
    }
    return 160 + controlsHeight
  }

  function cancelInput() {
    const hadColorPreview = colorPreviewActive || !!colorPreview
    colorPicker.cancel()
    const rejectedSliderPreview = [brightnessSlider.cancelPreview(), temperatureSlider.cancelPreview()].some(Boolean)
    colorPreviewActive = false
    return hadColorPreview || rejectedSliderPreview
  }

  return {
    heading,
    controls,
    error,
    lightMode: modeMenu,
    colorPicker,
    brightness: brightnessSlider,
    temperature: temperatureSlider,
    update,
    cancelInput,
    dispose() {
      disposed = true
      cancelPreviewFrame()
      const leftoverColorPreview = colorPreview
      colorPreview = null
      colorPicker.dispose()
      leftoverColorPreview && lightPreview.reject(leftoverColorPreview.entityId, leftoverColorPreview.token)
      const hadColorPreview = colorPreviewActive || !!leftoverColorPreview,
        rejectedSliderPreview = [brightnessSlider.cancelPreview(), temperatureSlider.cancelPreview()].some(Boolean)
      modeMenu.dispose()
      colorPreviewActive = false
      // 组合面板翻页 / 卸载时释放未提交预览，避免 3D 灯光停留在无主预览色上。
      if (hadColorPreview || rejectedSliderPreview) {
        wakeStage()
        syncLightStates({ preview: true })
      }
    },
  }
}
