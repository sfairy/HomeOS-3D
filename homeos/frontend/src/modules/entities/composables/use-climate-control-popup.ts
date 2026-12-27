/** 基于 useEntityPopupBase 获取实时实体，并派生模式/温度/湿度等展示信息。 */
import { computed, ref } from 'vue'
import { getEntityDomain } from '@homeos/shared/entity'
import { Settings, ThermometerSnowflake, Droplets, Fan, Flame, Power } from '@lucide/vue'
import { useEntityPopupBase, type EntityPopupBaseProps } from '@/modules/entities/composables/use-entity-popup'
import { useEntitiesStore } from '@/modules/entities/model/store/entities.store.ts'
import { useSliderCommit } from '@/modules/entities/composables/use-slider-commit'
import { clampInRange } from '@/core/ui/progress-bar'
import { resolveTemperatureUnit } from '@/modules/entities/model/temperature-unit'
import { notifyError } from '@/core/ui/toast'
import { getEntityDisplayName } from '@/modules/entities/model/derived'
import {
  HVAC_MODE_LABELS,
  climateFanModeLabel,
  climateHvacStateLabel,
  climatePresetModeLabel,
  climateAttrStringList,
  climateHasDualSetpoint,
  climateHasTargetTemp,
} from '@/modules/entities/model/control/climate'

/** HVAC 模式展示信息：图标、图标色 class、激活态 class（UI 壳层，标签在 control core）。 */
const modeMap = {
  auto: { icon: Settings, iconColor: 'ccp-ic-auto', activeClass: 'ccp-mode ccp-mode--auto' },
  cool: {
    icon: ThermometerSnowflake,
    iconColor: 'ccp-ic-cool',
    activeClass: 'ccp-mode ccp-mode--cool',
  },
  dry: { icon: Droplets, iconColor: 'ccp-ic-dry', activeClass: 'ccp-mode ccp-mode--dry' },
  fan_only: { icon: Fan, iconColor: 'ccp-ic-fan', activeClass: 'ccp-mode ccp-mode--fan' },
  heat: { icon: Flame, iconColor: 'ccp-ic-heat', activeClass: 'ccp-mode ccp-mode--heat' },
  off: { icon: Power, iconColor: 'ccp-ic-off', activeClass: 'ccp-mode ccp-mode--off' },
}
/**
 * 温控弹窗控制组合式函数。
 *
 * @param props 弹窗基座 props，提供实体 ID 等基础信息。
 * @returns 实时实体、派生展示信息及一系列服务调用方法。
 */
export function useClimateControlPopup(props: EntityPopupBaseProps) {
  const { liveEntity } = useEntityPopupBase(props)
  const entitiesStore = useEntitiesStore()
  const isBusy = ref(false)
  let commandToken = 0
  /**
   * 串行下发温控命令，避免重复点击与在途期间并发改状态。
   * 返回 false（失败 / 在途）供温度滑块回滚。
   */
  async function runCommand(label: string, action: () => Promise<unknown>): Promise<boolean> {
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

  /** 支持的 HVAC 模式列表（含 off）。 */
  const hvacModes = computed(() =>
    climateAttrStringList(liveEntity.value?.attributes as Record<string, unknown>, 'hvac_modes'),
  )
  /** 可切换的 HVAC 模式列表（剔除 off，off 由独立开关控制）。 */
  const activeHvacModes = computed(() => hvacModes.value.filter((mode: string) => mode !== 'off'))
  /** 支持的风扇模式列表。 */
  const fanModes = computed(() =>
    climateAttrStringList(liveEntity.value?.attributes as Record<string, unknown>, 'fan_modes'),
  )
  /** 支持的摆风模式列表。 */
  const swingModes = computed(() =>
    climateAttrStringList(liveEntity.value?.attributes as Record<string, unknown>, 'swing_modes'),
  )
  /** 支持的预设模式列表。 */
  const presetModes = computed(() =>
    climateAttrStringList(liveEntity.value?.attributes as Record<string, unknown>, 'preset_modes'),
  )
  /** 当前实体是否属于 fan domain（风扇走独立服务路径）。 */
  const isFan = computed(() => liveEntity.value?.entity_id?.startsWith('fan.'))

  /** 取当前实体 entity_id，无实体时返回空串。 */
  function entityId(): string {
    return liveEntity.value?.entity_id || ''
  }

  /**
   * 根据 HVAC 模式取展示信息（图标/颜色/激活 class/标签）。
   * 未知模式回退到默认图标与原模式字符串作为标签。
   * @param mode HVAC 模式字符串。
   */
  function modeInfo(mode: string) {
    const base = modeMap[mode as keyof typeof modeMap]
    if (base) return { ...base, label: HVAC_MODE_LABELS[mode] ?? mode }
    return {
      icon: Settings,
      iconColor: 'ccp-ic-default',
      activeClass: 'ccp-mode ccp-mode--default',
      label: mode,
    }
  }

  function getFanModeLabel(mode: string | null | undefined) {
    return climateFanModeLabel(mode)
  }

  function getHvacStateLabel(state: string | undefined) {
    return climateHvacStateLabel(state)
  }

  /** 实体显示名，用于弹窗标题。 */
  const entityName = computed(() => getEntityDisplayName(liveEntity.value?.entity_id ?? '', liveEntity.value))

  /** 状态色 class：制冷蓝、制热橙、关闭灰、其它默认。 */
  const stateColor = computed(() => {
    const state = liveEntity.value?.state
    if (state === 'cool') return 'ccp-state-cool'
    if (state === 'heat') return 'ccp-state-heat'
    if (state === 'off') return 'ccp-state-off'
    return 'ccp-state-default'
  })

  /** 温度步进，缺省 1。 */
  const tempStep = computed(() => Number(liveEntity.value?.attributes?.target_temp_step || 1))
  /** 最低温度，缺省 16。 */
  const minTemp = computed(() => Number(liveEntity.value?.attributes?.min_temp ?? 16))
  /** 最高温度，缺省 32。 */
  const maxTemp = computed(() => Number(liveEntity.value?.attributes?.max_temp ?? 32))

  /**
   * 目标温度：优先 temperature，其次 target_temp_low，缺省 24。
   * 最终经 clampInRange 钳制到 [minTemp, maxTemp]，越界回退 24。
   */
  const targetTemp = computed(() => {
    const attributes = liveEntity.value?.attributes || {}
    let targetValue
    if (attributes.temperature !== undefined) targetValue = Number(attributes.temperature)
    else if (attributes.target_temp_low !== undefined) targetValue = Number(attributes.target_temp_low)
    else targetValue = 24
    return clampInRange(targetValue, minTemp.value, maxTemp.value, 24)
  })

  /** 是否为双温区设定（同时存在 target_temp_low 与 target_temp_high）。 */
  const hasDualSetpoint = computed(() =>
    climateHasDualSetpoint(liveEntity.value?.attributes as Record<string, unknown>),
  )

  /** 双温区下限，缺省取 minTemp。 */
  const dualTempLow = computed(() => Number(liveEntity.value?.attributes?.target_temp_low ?? minTemp.value))
  /** 双温区上限，缺省取 maxTemp。 */
  const dualTempHigh = computed(() => Number(liveEntity.value?.attributes?.target_temp_high ?? maxTemp.value))

  /** 是否存在任何目标温度字段（用于决定是否展示温度控制区）。 */
  const hasTargetTemp = computed(() => climateHasTargetTemp(liveEntity.value?.attributes as Record<string, unknown>))

  /**
   * 提交目标温度到 HA。
   *
   * 双温区（heat_cool 类）设备只接受 `target_temp_low` / `target_temp_high`，
   * 单温区设备只接受 `temperature`：两者混发会被 HA 判为无效参数（命令被拒或静默忽略），
   * 因此这里按 `climateHasDualSetpoint` 二选一，且保证 high 至少比 low 大 2 度。
   * @param val 目标温度值。
   */
  async function setTempValue(val: number) {
    const domain = getEntityDomain(entityId()) || 'climate'
    const attrs = (liveEntity.value?.attributes || {}) as Record<string, unknown>
    const data: Record<string, number> = {}
    if (climateHasDualSetpoint(attrs)) {
      const curHigh = Number(attrs.target_temp_high)
      data.target_temp_low = val
      // 保证 high 不低于 low+2，避免温区交叉
      data.target_temp_high = Number.isFinite(curHigh) ? Math.max(val + 2, curHigh) : val + 2
    } else {
      data.temperature = val
    }
    return runCommand('设置空调温度', () =>
      entitiesStore.callService(domain, 'set_temperature', entityId(), data, false),
    )
  }
  /**
   * 温度滑块提交封装：提供 rangeValue、trackStyle、onInput、onChange、commit。
   * track 配置 min/max/step/color 由当前实体派生。
   */
  const {
    rangeValue: tempRange,
    trackStyle: tempTrackStyle,
    onInput: onTempInput,
    onChange: onTempChange,
    commit: commitTemp,
    cancelDrag: cancelTempDrag,
  } = useSliderCommit(targetTemp, {
    onCommit: (val: number) => setTempValue(val),
    track: () => ({
      min: minTemp.value,
      max: maxTemp.value,
      step: tempStep.value,
      color: 'var(--wk-accent, #ff9d2e)',
      colorEnd: 'var(--wk-accent-bright, #ffb358)',
      trackColor: 'var(--wk-line-soft, rgba(255, 255, 255, 0.07))',
    }),
  })

  /** 当前实际温度，无值或非法时返回 null。 */
  const currentTemp = computed(() => {
    const rawTemperature = liveEntity.value?.attributes?.current_temperature
    return rawTemperature != null && !Number.isNaN(Number(rawTemperature)) ? Number(rawTemperature) : null
  })

  /** 当前温度展示文本，无值时显示 '--'。 */
  const currentTempDisplay = computed(() => (currentTemp.value == null ? '--' : currentTemp.value))

  const temperatureUnit = computed(() => resolveTemperatureUnit(liveEntity.value?.attributes))

  /** 当前温度色调 class：按温度区间映射 hot/warm/comfy/cool/cold/muted。 */
  const currentTempTone = computed(() => {
    const temperature = currentTemp.value
    if (temperature == null) return 'tone-muted'
    if (temperature >= 35) return 'tone-hot'
    if (temperature >= 28) return 'tone-warm'
    if (temperature >= 22) return 'tone-comfy'
    if (temperature >= 16) return 'tone-cool'
    return 'tone-cold'
  })

  /**
   * 按 step 增减目标温度并提交。
   * 增量经 step 取整后钳制到 [minTemp, maxTemp]。
   * @param delta 步进倍数（正数升温，负数降温）。
   */
  async function adjustTemp(delta: number) {
    const step = tempStep.value
    const current = Number(targetTemp.value)
    let val = Math.round((current + delta * step) / step) * step
    if (val < minTemp.value) val = minTemp.value
    if (val > maxTemp.value) val = maxTemp.value
    return setTempValue(val)
  }

  /**
   * 设置摆风模式。
   * @param mode swing_mode 值。
   */
  async function setSwingMode(mode: string) {
    const domain = getEntityDomain(entityId()) || 'climate'
    return runCommand('设置摆风模式', () =>
      entitiesStore.callService(domain, 'set_swing_mode', entityId(), { swing_mode: mode }, false),
    )
  }

  /**
   * 调整双温区上下限。
   * low 调整时不能超过 high - step；high 调整时不能低于 low + step。
   * @param which 调整哪一端（low/high）。
   * @param delta 温度增量。
   */
  async function adjustDualTemp(which: 'low' | 'high', delta: number) {
    const low = dualTempLow.value
    const high = dualTempHigh.value
    const data: Record<string, number> = {}
    if (which === 'low') {
      const next = clampInRange(low + delta, minTemp.value, high - tempStep.value, low)
      data.target_temp_low = next
      data.target_temp_high = high
    } else {
      const next = clampInRange(high + delta, low + tempStep.value, maxTemp.value, high)
      data.target_temp_low = low
      data.target_temp_high = next
    }
    const domain = getEntityDomain(entityId()) || 'climate'
    return runCommand('设置双温区', () => entitiesStore.callService(domain, 'set_temperature', entityId(), data, false))
  }

  /**
   * 设置 HVAC 模式。
   * @param mode hvac_mode 值。
   */
  async function setHvacMode(mode: string) {
    const domain = getEntityDomain(entityId())
    return runCommand('设置空调模式', () =>
      entitiesStore.callService(domain, 'set_hvac_mode', entityId(), { hvac_mode: mode }, false),
    )
  }

  /**
   * 设置风扇模式。
   * @param mode fan_mode 值。
   */
  async function setFanMode(mode: string) {
    const domain = getEntityDomain(entityId()) || 'climate'
    return runCommand('设置风扇模式', () =>
      entitiesStore.callService(domain, 'set_fan_mode', entityId(), { fan_mode: mode }, false),
    )
  }

  /** 切换风扇开关：根据当前 state 决定 turn_on/turn_off。 */
  async function toggleFan() {
    return runCommand('切换风量', () => {
      const svc = liveEntity.value?.state === 'on' ? 'turn_off' : 'turn_on'
      return entitiesStore.callService('fan', svc, entityId(), null, false)
    })
  }

  /**
   * 取预设模式展示文本：emoji + 中文标签，无 emoji 时仅返回标签；
   * 未配置（undefined/null/空串）时回退为「—」。
   * @param mode preset_mode 值。
   */
  function getPresetLabel(mode: string | null | undefined) {
    return climatePresetModeLabel(mode)
  }

  /**
   * 设置预设模式。
   * @param mode preset_mode 值。
   */
  async function setPreset(mode: string) {
    const domain = getEntityDomain(entityId()) || 'climate'
    return runCommand('设置预设', () =>
      entitiesStore.callService(domain, 'set_preset_mode', entityId(), { preset_mode: mode }, false),
    )
  }

  return {
    liveEntity,
    entityName,
    isBusy,
    stateColor,
    activeHvacModes,
    fanModes,
    swingModes,
    presetModes,
    isFan,
    modeInfo,
    getFanModeLabel,
    getHvacStateLabel,
    hasTargetTemp,
    currentTemp,
    currentTempDisplay,
    temperatureUnit,
    currentTempTone,
    targetTemp,
    minTemp,
    maxTemp,
    tempStep,
    tempRange,
    tempTrackStyle,
    onTempInput,
    onTempChange,
    commitTemp,
    cancelTempDrag,
    adjustTemp,
    setHvacMode,
    setFanMode,
    toggleFan,
    hasDualSetpoint,
    dualTempLow,
    dualTempHigh,
    adjustDualTemp,
    setSwingMode,
    getPresetLabel,
    setPreset,
  }
}
