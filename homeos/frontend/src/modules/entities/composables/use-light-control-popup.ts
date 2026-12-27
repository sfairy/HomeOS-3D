/** 灯光控制弹窗组合式函数模块。 */
import { ref, computed, watch, onMounted, onBeforeUnmount } from 'vue'
import { useLiveEntity } from '@/modules/entities/composables/use-live-entity'
import { useEntityPopupHeader } from '@/modules/entities/composables/use-entity-popup'
import { useHaEntityService } from '@/modules/entities/model/ha'
import { notifyError } from '@/core/ui/toast'
import { useSliderCommit } from '@/modules/entities/composables/use-slider-commit'
import { fetchEntityById } from '@/modules/entities/model/cold-fetch'
import {
  sliderTrackStyle,
  colorTempSliderTrackStyle,
  kelvinToMireds,
  clampKelvinForDevice,
  resolveKelvinBounds,
  resolveEntityColorTempKelvinForUi,
  resolveColorTempStep,
} from '@/core/ui/progress-bar'

import {
  LIGHT_COLOR_PRESETS as COLOR_PRESETS,
  pickLightCapabilityAttrs,
  resolveLightCapabilities,
  lightBrightnessPct,
  lightBrightnessFromPct,
  hsvToRgb,
  rgbToHs,
  buildLightTurnOnData,
  type LightCapabilities,
} from '@/modules/entities/model/control/light'
// `hexToRgb` 的**唯一实现**在 `@/shared/utils/ui/color.util`（3/6 位校验 + 非法回落黑）；
// `domain/entity/control/light` 里那份不校验的副本已删（非法输入会产出 NaN 通道）。
import { hexToRgbOrBlack as hexToRgb } from '@/core/ui/color'

/**
 * 弹窗高度估算用的区块高度（px，按实测渲染值取整）：外壳内边距 + 标题 + 电源行 +
 * 倒计时芯片为基准，之后按实际渲染能力逐块累加。
 * 仅参与贴边翻转 / 钳制计算，不参与真实布局。
 */
const POPUP_BASE_HEIGHT = 190
/** 只有灯亮着才渲染倒计时芯片，所以单独计入 */
const POPUP_COUNTDOWN_HEIGHT = 56
const POPUP_SLIDER_HEIGHT = 70
/** 色温区块比普通滑块多一行「暖 / 冷」刻度与双行读数 */
const POPUP_COLOR_TEMP_HEIGHT = 106
const POPUP_TAB_HEIGHT = 52
const POPUP_PALETTE_HEIGHT = 206
const POPUP_EFFECT_HEIGHT = 58
const POPUP_TRANSITION_HEIGHT = 44

/** HA color_mode 里表示「真彩色」的模式名（用于把面板页签同步成色彩） */
const COLOR_MODE_NAMES = new Set(['hs', 'rgb', 'xy', 'rgbw', 'rgbww'])

/**
 * 灯光控制弹窗组合式函数。
 *
 * 调用场景：LightControlPopup 组件 setup 中调用，提供开关、亮度、色温、
 * 颜色色盘/预设、过渡时间等控制能力。
 *
 * @param props 组件 props，需提供 entity.entity_id
 * @returns 灯光弹窗所需的全部响应式状态与控制方法
 */
export function useLightControlPopup(props: { entityId?: string; entity?: { entity_id?: string } | null }) {
  const { callService } = useHaEntityService()
  const isBusy = ref(false)
  let commandToken = 0
  /**
   * 串行下发灯光命令并兜底错误提示。返回 false 表示本次未执行或失败，
   * 滑块提交据此回滚到实体当前值。重复点击在途期间直接忽略。
   */
  async function runCommand(label: string, action: () => Promise<void>): Promise<boolean> {
    if (isBusy.value) return false
    const token = ++commandToken
    isBusy.value = true
    try {
      await action()
      return true
    } catch (error) {
      notifyError(error, label)
      return false
    } finally {
      if (token === commandToken) isBusy.value = false
    }
  }
  // 能力属性（supported_color_modes/Kelvin 范围等），需通过 REST 刷新获取完整值
  const capabilityAttrs = ref<Record<string, unknown>>({})
  const liveEntity = useLiveEntity(
    () => props.entityId || props.entity?.entity_id,
    () => props.entity,
  )
  const resolveEntityId = () => props.entityId || props.entity?.entity_id || liveEntity.value?.entity_id

  /**
   * 通过 REST 刷新灯光能力属性（WS 推送可能不含 min/max_color_temp_kelvin 等字段）。
   * 仅在返回的 entity_id 匹配时更新 capabilityAttrs，避免切换实体时回写旧值。
   */
  async function refreshLightCapabilities() {
    const entityId = resolveEntityId()
    if (!entityId) return
    const fresh = await fetchEntityById(entityId, { refresh: true })
    if (fresh?.entity_id === entityId && fresh) {
      capabilityAttrs.value = pickLightCapabilityAttrs(fresh.attributes as Record<string, unknown>)
    }
  }

  onMounted(refreshLightCapabilities)
  // 实体切换时清空能力属性并重新刷新
  watch(
    () => props.entityId || props.entity?.entity_id || liveEntity.value?.entity_id,
    () => {
      capabilityAttrs.value = {}
      refreshLightCapabilities()
    },
  )

  // 合并实时 attributes 与能力 attributes（能力字段优先，覆盖 WS 不完整值）
  const lightAttrs = computed(() => ({
    ...(liveEntity.value?.attributes ?? {}),
    ...capabilityAttrs.value,
  }))
  const entityRef = computed(() => liveEntity.value)
  const { entityName } = useEntityPopupHeader(entityRef)
  // 是否点亮
  const isOn = computed(() => liveEntity.value?.state === 'on')

  // 实体能力（亮度 / 色温 / 彩色 / 灯效 / 过渡）：决定弹窗展示哪些控制区块
  const capabilities = computed<LightCapabilities>(() => resolveLightCapabilities(lightAttrs.value))
  /** 可调亮度 */
  const supportsBrightness = computed(() => capabilities.value.brightness)
  /** 支持 RGB/HS/XY/RGBW/RGBWW 彩色 */
  const hasRgb = computed(() => capabilities.value.color)
  /** 支持色温（color_temp 模式） */
  const hasColorTemp = computed(() => capabilities.value.colorTemp)
  /** 设备可用灯效名列表 */
  const effects = computed(() => capabilities.value.effects)
  /** 支持过渡（渐入） */
  const supportsTransition = computed(() => capabilities.value.transition)
  /** 纯开关灯：没有任何可调参数，只保留电源按钮与定时 */
  const switchOnly = computed(() => capabilities.value.switchOnly)
  /** 同时支持色温与彩色时才需要「色温 / 色彩」页签 */
  const hasColorModeSwitch = computed(() => hasRgb.value && hasColorTemp.value)

  /**
   * 色彩控制页签：色温 / 彩色。
   * 只有同时具备两种能力才可切换；单一能力时由 activeColorMode 直接锁定。
   */
  const colorModeTab = ref<'temperature' | 'color'>('temperature')
  // 跟随实体上报的 color_mode：别的终端切到色温时，本面板也切过去
  watch(
    () => lightAttrs.value?.color_mode,
    (mode) => {
      // brightness / white 模式既不是色温也不是彩色，保持用户当前页签不动
      if (mode === 'color_temp' && hasColorTemp.value) colorModeTab.value = 'temperature'
      else if (mode && COLOR_MODE_NAMES.has(String(mode)) && hasRgb.value) colorModeTab.value = 'color'
    },
    { immediate: true },
  )
  const activeColorMode = computed<'temperature' | 'color'>(() =>
    hasColorModeSwitch.value ? colorModeTab.value : hasRgb.value ? 'color' : 'temperature',
  )

  /**
   * 弹窗高度估算（只用于贴边时的翻转 / 钳制）。
   * 按实际渲染的区块累加：色盘最高，滑块次之，纯开关最低。
   */
  const popupHeight = computed(() => {
    let height = POPUP_BASE_HEIGHT + (isOn.value ? POPUP_COUNTDOWN_HEIGHT : 0)
    if (supportsBrightness.value) height += POPUP_SLIDER_HEIGHT
    if (hasColorModeSwitch.value) height += POPUP_TAB_HEIGHT
    if (activeColorMode.value === 'color') height += POPUP_PALETTE_HEIGHT
    else if (hasColorTemp.value) height += POPUP_COLOR_TEMP_HEIGHT
    if (effects.value.length) height += POPUP_EFFECT_HEIGHT
    if (supportsTransition.value) height += POPUP_TRANSITION_HEIGHT
    return height
  })

  // 关灯后 HA 不再上报 brightness，记住上次亮度避免滑块掉到 1%
  const rememberedBrightnessPct = ref<number | null>(null)
  const rawBrightnessPct = computed(() => lightBrightnessPct(liveEntity.value?.state, lightAttrs.value?.brightness))
  watch(
    rawBrightnessPct,
    (pct) => {
      if (isOn.value && pct > 1) rememberedBrightnessPct.value = pct
    },
    { immediate: true },
  )
  // 亮度百分比：亮着取实体值，关灯回退到上次亮度（再兜底 100%）
  const brightnessPct = computed(() => (isOn.value ? rawBrightnessPct.value : (rememberedBrightnessPct.value ?? 100)))

  // 是否使用 Kelvin API（部分灯具支持 color_temp_kelvin 而非 mireds）
  const usesKelvinApi = computed(() => {
    const attrs = lightAttrs.value
    return attrs.min_color_temp_kelvin != null || attrs.max_color_temp_kelvin != null
  })

  // 设备 Kelvin 范围、步长、当前 UI 色温值
  const deviceKelvinBounds = computed(() => resolveKelvinBounds(lightAttrs.value))
  const minKelvin = computed(() => deviceKelvinBounds.value.min)
  const maxKelvin = computed(() => deviceKelvinBounds.value.max)
  const colorTempStep = computed(() => resolveColorTempStep(minKelvin.value, maxKelvin.value))
  const colorTempVal = computed(() => resolveEntityColorTempKelvinForUi(lightAttrs.value))

  // 色温滑块：拖拽本地值与提交解耦，释放时调用 setColorTemp
  const {
    localValue: colorTempLocal,
    rangeValue: colorTempRange,
    trackStyle: colorTempTrackStyle,
    onInput: onColorTempInput,
    onChange: onColorTempChange,
    commit: commitColorTemp,
    cancelDrag: cancelColorTemp,
  } = useSliderCommit(colorTempVal, {
    onCommit: (nextColorTemp: number) => setColorTemp(nextColorTemp),
    track: () => ({ min: minKelvin.value, max: maxKelvin.value, step: colorTempStep.value }),
    buildTrackStyle: (value: number, { min, max, step }: { min: number; max: number; step: number }) =>
      colorTempSliderTrackStyle(value, min, max, 'var(--wk-line-soft, rgba(255, 255, 255, 0.07))', step),
  })

  // 亮度滑块：amber 变体，释放时调用 setBrightness
  const {
    localValue: brightnessLocal,
    rangeValue: brightnessRange,
    trackStyle: brightnessTrackStyle,
    onInput: onBrightnessInput,
    onChange: onBrightnessChange,
    commit: commitBrightness,
    cancelDrag: cancelBrightness,
  } = useSliderCommit(brightnessPct, {
    onCommit: (nextBrightness: number) => setBrightness(nextBrightness),
    track: () => ({
      min: 1,
      max: 100,
      step: 1,
      color: 'var(--wk-accent, #ff9d2e)',
      colorEnd: 'var(--wk-accent-bright, #ffb358)',
      trackColor: 'var(--wk-line-soft, rgba(255, 255, 255, 0.07))',
    }),
  })

  // 过渡时间（秒）、色盘 DOM 引用、色盘坐标（hueX 0-100，satY 0-100 自上而下）
  const transitionTime = ref(0)
  /** 渐入时长：>0 时随每次 turn_on 一起下发，0 表示不下发（设备走默认） */
  const transition = computed(() => (transitionTime.value > 0 ? transitionTime.value : 0))
  const paletteRef = ref<HTMLElement | null>(null)
  const hueX = ref(50)
  const satY = ref(50)

  // 过渡时间滑块轨道样式（0-10 秒，步长 0.5）
  const transitionTrackStyle = computed(() =>
    sliderTrackStyle({
      value: transitionTime.value,
      min: 0,
      max: 10,
      step: 0.5,
      color: 'var(--wk-accent, #ff9d2e)',
      colorEnd: 'var(--wk-accent-bright, #ffb358)',
      trackColor: 'var(--wk-line-soft, rgba(255, 255, 255, 0.07))',
    }),
  )
  /**
   * 根据实体 hs_color 或 rgb_color 同步色盘坐标。
   * 优先使用 hs_color，其次将 rgb_color 转为 HS 后映射到色盘。
   */
  function syncColorPickerFromEntity() {
    const entity = liveEntity.value
    const hsColor = entity?.attributes?.hs_color as number[] | undefined
    if (hsColor && hsColor.length >= 2) {
      // hue 0-360 → 0-100，sat 0-100 → 0-100（自上而下取反）
      hueX.value = Math.round(hsColor[0] / 3.6)
      satY.value = 100 - hsColor[1]
      return
    }
    const rgb = entity?.attributes?.rgb_color as number[] | undefined
    if (rgb && rgb.length >= 3) {
      const converted = rgbToHs(rgb[0], rgb[1], rgb[2])
      hueX.value = Math.round(converted.h / 3.6)
      satY.value = 100 - converted.s
    }
  }

  onMounted(syncColorPickerFromEntity)
  watch(() => liveEntity.value?.entity_id, syncColorPickerFromEntity)
  // 实体上报 transition 时同步本地过渡时间
  watch(
    () => liveEntity.value?.attributes?.transition,
    (nextTransition) => {
      if (nextTransition != null && !Number.isNaN(Number(nextTransition))) transitionTime.value = Number(nextTransition)
    },
    { immediate: true },
  )

  // 当前 RGB 颜色：优先 rgb_color，其次 hs_color 转换，缺省暖黄
  const rgbColor = computed(() => {
    const rgb = liveEntity.value?.attributes?.rgb_color as number[] | undefined
    if (rgb && rgb.length >= 3) return { r: rgb[0], g: rgb[1], b: rgb[2] }
    const hsColor = liveEntity.value?.attributes?.hs_color as number[] | undefined
    if (hsColor && hsColor.length >= 2) return hsvToRgb(hsColor[0], hsColor[1])
    return { r: 255, g: 200, b: 100 }
  })

  // HEX 颜色字符串（大写，无 # 前缀）
  const hexColor = computed(() => {
    const { r: red, g: green, b: blue } = rgbColor.value
    return [red, green, blue]
      .map((channel) => channel.toString(16).padStart(2, '0'))
      .join('')
      .toUpperCase()
  })

  /**
   * 色盘按下时启动拖拽：注册 mousemove/touchmove/mouseup/touchend 监听，
   * 释放时提交颜色。
   * @param e 鼠标或触摸事件
   */
  /**
   * 色盘拖拽的全局监听清理句柄。
   *
   * 拖拽过程中弹窗可能被关闭或组件卸载（popup 消失、路由切换、实体切换等），
   * 仅在 mouseup/touchend 解绑会漏掉全局监听，之后任意 mouseup 都会对已关闭的
   * 面板下发多余的 light.turn_on。因此把清理句柄保留在作用域上，由
   * onBeforeUnmount 兜底解绑，并禁止卸载后的意外提交。
   */
  let stopPicking: (() => void) | null = null

  function startPickColor(event: MouseEvent | TouchEvent) {
    const rect = paletteRef.value?.getBoundingClientRect()
    if (!rect) return
    if (stopPicking) stopPicking()
    updateFromEvent(event, rect)
    const move = (ev: MouseEvent | TouchEvent) => updateFromEvent(ev, rect)
    const handlePointerUp = (ev: MouseEvent | TouchEvent) => {
      stopPicking?.()
      stopPicking = null
      if (ev) updateFromEvent(ev, rect)
      commitPickerColor()
    }
    // 卸载兜底 / 触摸被打断：只解绑监听，不提交颜色（用户没有完成这次取色）
    stopPicking = () => {
      window.removeEventListener('mousemove', move)
      window.removeEventListener('mouseup', handlePointerUp)
      window.removeEventListener('touchmove', move)
      window.removeEventListener('touchend', handlePointerUp)
      window.removeEventListener('touchcancel', cancel)
    }
    const cancel = () => {
      stopPicking?.()
      stopPicking = null
    }
    window.addEventListener('mousemove', move)
    window.addEventListener('mouseup', handlePointerUp)
    window.addEventListener('touchmove', move)
    window.addEventListener('touchend', handlePointerUp)
    // 触摸被系统打断（来电、手势返回等）时结束拖拽，避免监听残留与误提交
    window.addEventListener('touchcancel', cancel)
  }

  onBeforeUnmount(() => {
    stopPicking?.()
    stopPicking = null
  })

  /**
   * 根据事件坐标更新色盘 hueX/satY（clamp 到 0-100）。
   * @param event 鼠标或触摸事件
   * @param rect 色盘 boundingClientRect
   */
  function updateFromEvent(event: MouseEvent | TouchEvent, rect: DOMRect) {
    const point = 'touches' in event ? event.touches[0] : event
    const x = Math.max(0, Math.min(100, ((point.clientX - rect.left) / rect.width) * 100))
    const y = Math.max(0, Math.min(100, ((point.clientY - rect.top) / rect.height) * 100))
    hueX.value = Math.round(x)
    satY.value = Math.round(y)
  }

  /**
   * 色盘键盘操作：左/右调整色相，上/下调整饱和度，Shift 加速，操作即提交。
   * 使色盘满足键盘可用性（role=slider + 方向键）。
   * @param event 键盘事件
   */
  function handlePaletteKeydown(event: KeyboardEvent) {
    const step = event.shiftKey ? 10 : 2
    switch (event.key) {
      case 'ArrowLeft':
        event.preventDefault()
        hueX.value = Math.max(0, hueX.value - step)
        commitPickerColor()
        break
      case 'ArrowRight':
        event.preventDefault()
        hueX.value = Math.min(100, hueX.value + step)
        commitPickerColor()
        break
      case 'ArrowUp':
        event.preventDefault()
        satY.value = Math.max(0, satY.value - step)
        commitPickerColor()
        break
      case 'ArrowDown':
        event.preventDefault()
        satY.value = Math.min(100, satY.value + step)
        commitPickerColor()
        break
    }
  }

  /** 提交色盘当前颜色（hueX/satY → RGB → HA service） */
  function commitPickerColor() {
    const h = Math.round(hueX.value * 3.6)
    const saturation = 100 - satY.value
    applyRgbColor(hsvToRgb(h, saturation))
  }

  /**
   * 下发 RGB 颜色到 HA light.turn_on。
   * @param param0 RGB 对象
   */
  async function applyRgbColor({ r: red, g: green, b: blue }: { r: number; g: number; b: number }) {
    const entityId = liveEntity.value?.entity_id
    if (!entityId) return false
    return runCommand('设置颜色失败', () =>
      callService(
        'light',
        'turn_on',
        entityId,
        buildLightTurnOnData({ rgbColor: [red, green, blue], ...transitionPayload() }),
        '设置颜色失败',
      ),
    )
  }

  /**
   * 切换「色温 / 色彩」页签。
   * 灯亮着时立即把设备切到对应色彩模式（HA 里 mode 本身就是设备状态）；
   * 关灯时只切面板，避免用户只是想看看颜色就把灯点亮。
   * @param mode 目标色彩模式
   */
  function selectColorMode(mode: 'temperature' | 'color') {
    if (mode === 'temperature' && !hasColorTemp.value) return
    if (mode === 'color' && !hasRgb.value) return
    if (activeColorMode.value === mode) return
    colorModeTab.value = mode
    if (!isOn.value) return
    if (mode === 'temperature') void setColorTemp(colorTempLocal.value)
    else void applyRgbColor(rgbColor.value)
  }

  /** 当前灯效名（空串表示无灯效） */
  const effectValue = computed(() => String(lightAttrs.value?.effect ?? ''))

  /**
   * 切换灯效。HA 约定用 `effect: 'off'` 关闭灯效。
   * @param nextEffect 灯效名；空串表示关闭
   */
  async function setEffect(nextEffect: string) {
    const entityId = liveEntity.value?.entity_id
    if (!entityId) return false
    return runCommand('灯效设置失败', () =>
      callService(
        'light',
        'turn_on',
        entityId,
        { effect: nextEffect || 'off', ...transitionPayload() },
        '灯效设置失败',
      ),
    )
  }

  /**
   * 应用预设颜色：更新色盘坐标并立即下发 RGB。
   * @param hex HEX 字符串
   */
  function applyPresetColor(hex: string) {
    const { r: red, g: green, b: blue } = hexToRgb(hex)
    const hsColor = rgbToHs(red, green, blue)
    hueX.value = Math.round(hsColor.h / 3.6)
    satY.value = 100 - hsColor.s
    applyRgbColor({ r: red, g: green, b: blue })
  }

  /** 切换灯光开关 */
  async function togglePower() {
    const entityId = liveEntity.value?.entity_id
    if (!entityId) return false
    const svc = isOn.value ? 'turn_off' : 'turn_on'
    return runCommand('开关失败', () => callService('light', svc, entityId, undefined, '开关失败'))
  }

  /**
   * 设置亮度百分比。
   * @param brightnessValue 0-100
   */
  async function setBrightness(brightnessValue: number) {
    const entityId = liveEntity.value?.entity_id
    if (!entityId) return false
    // HA 同时接受 brightness_pct 与 brightness；核心统一转 brightness 位
    return runCommand('亮度设置失败', () =>
      callService(
        'light',
        'turn_on',
        entityId,
        {
          brightness_pct: brightnessValue,
          brightness: lightBrightnessFromPct(brightnessValue),
          ...transitionPayload(),
        },
        '亮度设置失败',
      ),
    )
  }

  /** 通用附加参数：把「渐入」时长带给每一次 turn_on，否则渐入只对开关那一次生效 */
  function transitionPayload() {
    return transition.value > 0 ? { transition: transition.value } : {}
  }
  /**
   * 构建色温 service data：支持 Kelvin API 的设备用 color_temp_kelvin，
   * 否则转换为 mireds（color_temp）并 clamp 到设备范围。
   * @param kelvin Kelvin 色温值
   * @returns service payload
   */
  function buildColorTempServiceData(kelvin: number) {
    const attrs = lightAttrs.value
    const k = clampKelvinForDevice(kelvin, attrs) ?? kelvin
    if (usesKelvinApi.value) return { color_temp_kelvin: k }
    const minM = Number(readAttrNumber(attrs, 'min_mireds', 'min_mired') ?? 153)
    const maxM = Number(readAttrNumber(attrs, 'max_mireds', 'max_mired') ?? 500)
    const mireds = Math.max(minM, Math.min(maxM, kelvinToMireds(Number(k)) ?? minM))
    return { color_temp: mireds }
  }

  /**
   * 从 attributes 中按候选 key 顺序读取第一个有效数值。
   * @param attrs 属性对象
   * @param keys 候选 key 列表
   * @returns 第一个有效数值或 null
   */
  function readAttrNumber(attrs: Record<string, unknown>, ...keys: string[]) {
    for (const key of keys) {
      if (attrs[key] == null) continue
      const numericValue = Number(attrs[key])
      if (Number.isFinite(numericValue)) return numericValue
    }
    return null
  }

  /**
   * 设置色温（Kelvin）。
   * @param colorTempValue Kelvin 色温值
   */
  async function setColorTemp(colorTempValue: number) {
    const entityId = liveEntity.value?.entity_id
    if (!entityId) return false
    const data = { ...buildColorTempServiceData(colorTempValue), ...transitionPayload() }
    return runCommand('色温设置失败', () => callService('light', 'turn_on', entityId, data, '色温设置失败'))
  }

  /** 应用过渡时间到灯光 */
  async function applyTransition() {
    const entityId = liveEntity.value?.entity_id
    if (!entityId) return false
    return runCommand('过渡设置失败', () =>
      callService('light', 'turn_on', entityId, { transition: transitionTime.value }, '过渡设置失败'),
    )
  }

  return {
    liveEntity,
    entityName,
    isOn,
    isBusy,
    popupHeight,
    supportsBrightness,
    hasRgb,
    hasColorTemp,
    hasColorModeSwitch,
    activeColorMode,
    selectColorMode,
    effects,
    effectValue,
    setEffect,
    supportsTransition,
    switchOnly,
    minKelvin,
    maxKelvin,
    colorTempStep,
    colorTempLocal,
    colorTempRange,
    colorTempTrackStyle,
    onColorTempInput,
    onColorTempChange,
    commitColorTemp,
    cancelColorTemp,
    brightnessLocal,
    brightnessRange,
    brightnessTrackStyle,
    onBrightnessInput,
    onBrightnessChange,
    commitBrightness,
    cancelBrightness,
    transitionTime,
    transitionTrackStyle,
    paletteRef,
    hueX,
    satY,
    rgbColor,
    hexColor,
    colorPresets: COLOR_PRESETS,
    startPickColor,
    handlePaletteKeydown,
    applyPresetColor,
    togglePower,
    applyTransition,
  }
}
