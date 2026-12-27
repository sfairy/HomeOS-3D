/**
 * 弹窗实体读数语义解析：把实体状态/数值收敛成统一的 tone（配色语义）与 kind（排版语义）。
 *
 * 配色原则：
 * - neutral：普通读数/设定目标值/未归入其它语义的状态
 * - active：开关已开启、选择项已选中、场景/控制激活、可调控设定值（温度、亮度、音量、风速等）
 * - positive：正常/健康/已锁定/运行中/充电中（NAS 正常、门锁已锁、扫地机运行）
 * - info：温度类实体读数、媒体/网络信息、打开或过渡中的状态
 * - warning：需要留意的状态（未锁定、低电量、资源占用偏高、已暂停、问题传感器触发）
 * - danger：异常/故障/严重告警/错误
 * - muted：关闭/空闲/未知/不可用/时间戳/次要元数据
 */
import { batteryLevelTone, batteryToneToValueTone } from '@/studio/shared/util/battery-level'

export type ValueTone = 'neutral' | 'active' | 'positive' | 'info' | 'warning' | 'danger' | 'muted'

export type ValueKind = 'number' | 'state' | 'timestamp' | 'text'

export interface ValueSemantics {
  tone: ValueTone
  kind: ValueKind
  available: boolean
  active: boolean
  warning: boolean
  danger: boolean
  percent: number | null
  value: number | null
  state: string
}

export interface ValueSemanticsInput {
  entityId?: string
  /** 兼容直接传 state 字符串或状态对象 */
  state?: unknown
  /** 状态对象（newState 或平铺 state 均可） */
  stateObj?: any
  value?: number | string | null
  unit?: string
  domain?: string
  deviceClass?: string
  metricKind?: string
  kind?: ValueKind
  tone?: ValueTone
  role?: 'status' | 'value' | 'state' | 'battery' | 'metric' | 'timestamp' | 'reading'
  available?: boolean
  active?: boolean
  warning?: boolean
  danger?: boolean
  percent?: number | null
}

function clampPercent(value: number): number {
  return Math.max(0, Math.min(100, value))
}

/** 电量阈值统一走共享 `batteryLevelTone()`：≤20% 危险，≤40% 警告，其余保持中性。 */
function batteryToneFromPercent(percent: number | null): ValueTone {
  if (percent === null) return 'neutral'
  return batteryToneToValueTone(batteryLevelTone(percent))
}

/** 资源占用阈值：≥90% 危险，≥80% 警告，其余保持中性。 */
function resourceToneFromPercent(percent: number | null): ValueTone {
  if (percent === null) return 'neutral'
  if (percent >= 90) return 'danger'
  if (percent >= 80) return 'warning'
  return 'neutral'
}

function resolveBinarySensorTone(state: string, deviceClass: string): ValueTone {
  const on = ['on', 'open', 'opening', 'true', 'detected'].includes(state)
  switch (deviceClass) {
    case 'door':
    case 'window':
    case 'garage_door':
    case 'opening':
      return on ? 'warning' : 'muted'
    case 'moisture':
    case 'smoke':
    case 'carbon_monoxide':
    case 'tamper':
      return on ? 'danger' : 'muted'
    // 燃气告警按计划统一使用 warning（水浸/烟雾/CO 才是 danger）。
    case 'gas':
      return on ? 'warning' : 'muted'
    case 'problem':
      return on ? 'danger' : 'positive'
    case 'connectivity':
      return on ? 'positive' : 'danger'
    case 'battery':
      return on ? 'danger' : 'positive'
    case 'running':
      return on ? 'positive' : 'muted'
    case 'motion':
    case 'occupancy':
    case 'presence':
    case 'sound':
    case 'vibration':
    case 'motion_energy':
      return on ? 'info' : 'muted'
    case 'lock':
      return on ? 'warning' : 'positive'
    case 'power':
    case 'plug':
      return on ? 'active' : 'muted'
    default:
      return on ? 'positive' : 'muted'
  }
}

function resolveStateTone(domain: string, state: string, deviceClass: string): ValueTone {
  if (domain === 'lock') {
    if (state === 'locked') return 'positive'
    if (['unlocked', 'open', 'opening'].includes(state)) return 'warning'
    if (['locking', 'unlocking'].includes(state)) return 'info'
    if (state === 'jammed') return 'danger'
    return 'muted'
  }
  if (domain === 'binary_sensor') return resolveBinarySensorTone(state, deviceClass)
  if (domain === 'cover' || domain === 'valve') {
    if (['open', 'opening', 'closing'].includes(state)) return 'info'
    return 'muted'
  }
  if (domain === 'climate' || domain === 'water_heater') {
    return state === 'off' || state === 'unavailable' ? 'muted' : 'positive'
  }
  if (domain === 'vacuum' || domain === 'lawn_mower') {
    if (['error', 'failed', 'fault'].includes(state)) return 'danger'
    if (['paused', 'low_battery'].includes(state)) return 'warning'
    if (['cleaning', 'mowing', 'moving', 'running'].includes(state)) return 'positive'
    if (['returning', 'going_home'].includes(state)) return 'info'
    return 'muted'
  }
  if (domain === 'media_player') {
    if (state === 'playing') return 'info'
    if (['paused', 'buffering'].includes(state)) return 'warning'
    if (state === 'on') return 'active'
    return 'muted'
  }
  if (['switch', 'light', 'fan', 'input_boolean', 'humidifier', 'siren', 'remote', 'sensor'].includes(domain)) {
    if (state === 'on') return 'active'
    if (state === 'off') return 'muted'
  }
  if (domain === 'scene') return state === 'unknown' ? 'muted' : 'active'
  if (['running', 'cleaning', 'mowing', 'healthy', 'ok', 'normal', 'good', 'locked', 'active'].includes(state))
    return 'positive'
  if (['warning', 'degraded', 'low', 'paused'].includes(state)) return 'warning'
  if (['error', 'failed', 'fail', 'fault', 'critical', 'crashed', 'jammed', 'offline', 'unavailable'].includes(state))
    return 'danger'
  if (['off', 'idle', 'standby', 'docked', 'closed', 'none'].includes(state)) return 'muted'
  return 'neutral'
}

/**
 * 解析单个实体读数。调用方可以传入明确的 tone/warning/danger 覆盖状态推断。
 */
export function resolveEntityValueSemantics(input: ValueSemanticsInput = {}): ValueSemantics {
  const live =
    input.stateObj?.newState ??
    input.stateObj ??
    (input.state && typeof input.state === 'object' ? (input.state as Record<string, unknown>) : null)
  const rawState =
    live && typeof live === 'object' && 'state' in live
      ? String((live as { state?: unknown }).state ?? '')
      : input.state != null
        ? String(input.state)
        : ''
  const state = rawState.trim().toLowerCase()
  const entityId = String(input.entityId || '')
  const domain = String(input.domain || entityId.split('.')[0] || '').toLowerCase()
  const attributes = ((live as { attributes?: Record<string, unknown> } | null)?.attributes || {}) as Record<
    string,
    unknown
  >
  const deviceClass = String(input.deviceClass || attributes.device_class || '').toLowerCase()
  const unit = String(input.unit ?? attributes.unit_of_measurement ?? '').trim()
  const executable = /^(button|input_button|scene)\./.test(entityId)
  const available =
    input.available ??
    ((live as { available?: boolean } | null)?.available !== false &&
      state !== 'unavailable' &&
      (state !== 'unknown' || executable))

  let numericValue: number | null = null
  if (typeof input.value === 'number' && Number.isFinite(input.value)) numericValue = input.value
  else if (typeof input.value === 'string' && input.value.trim() !== '' && Number.isFinite(Number(input.value)))
    numericValue = Number(input.value)
  else if (state !== '' && Number.isFinite(Number(state))) numericValue = Number(state)
  const isBattery =
    input.role === 'battery' ||
    deviceClass === 'battery' ||
    /(^|[_\.])battery(level|percent|percentage)?($|[_\-\d])/.test(entityId.toLowerCase())
  const isTemperatureReading =
    deviceClass === 'temperature' ||
    /^(°\s*[CF]|℃|℉|K)$/i.test(unit) ||
    /(^|[_\.])temperature($|[_\-\d])/.test(entityId.toLowerCase())
  const isPercentMetric =
    input.role === 'metric' ||
    (unit === '%' &&
      /\b(usage|used|disk|storage|cpu|memory|load|pool|volume|capacity)\b/i.test(
        entityId + ' ' + String(input.metricKind || ''),
      ))
  const percent =
    input.percent != null
      ? clampPercent(Number(input.percent))
      : isBattery && numericValue !== null && (unit === '%' || numericValue <= 100)
        ? clampPercent(numericValue)
        : isPercentMetric && numericValue !== null && unit === '%'
          ? clampPercent(numericValue)
          : null

  let kind: ValueKind = input.kind || 'state'
  if (!input.kind) {
    if (input.role === 'timestamp' || input.metricKind === 'timestamp' || deviceClass === 'timestamp')
      kind = 'timestamp'
    else if (input.role === 'battery' || isBattery || typeof input.value === 'number') kind = 'number'
    else if (unit || (numericValue !== null && state !== '' && domain !== 'binary_sensor')) kind = 'number'
    else if (domain === 'binary_sensor' || domain === 'lock' || domain === 'cover' || domain === 'climate')
      kind = 'state'
  }

  const warning = input.warning === true
  const danger = input.danger === true
  let tone: ValueTone

  if (!available) tone = 'muted'
  else if (input.tone) tone = input.tone
  else if (danger) tone = 'danger'
  else if (warning) tone = 'warning'
  else if (input.active) tone = 'active'
  else if (kind === 'timestamp') tone = 'muted'
  else if (isBattery) tone = batteryToneFromPercent(percent)
  else if (input.role === 'metric' || isPercentMetric) tone = resourceToneFromPercent(percent)
  else if (kind === 'number') tone = isTemperatureReading ? 'info' : 'neutral'
  else {
    const stateTone = resolveStateTone(domain, state, deviceClass)
    // 覆盖 input.state 为 "on" 但 domain 未知（例如二进制小卡片）时仍走状态语义。
    tone = stateTone
  }

  return {
    tone,
    kind,
    available,
    active: tone === 'active',
    warning: tone === 'warning',
    danger: tone === 'danger',
    percent,
    value: numericValue,
    state,
  }
}

/** 把语义写到 DOM 属性上：`data-tone` / `data-kind` + 统一的 `.i3d-value` 钩子类。 */
export function setValueTone(
  element: { dataset?: DOMStringMap; classList?: DOMTokenList } | null | undefined,
  tone: ValueTone,
  kind?: ValueKind,
): void {
  if (!element) return
  element.classList?.add('i3d-value')
  if (element.dataset) {
    if (element.dataset.tone !== tone) element.dataset.tone = tone
    if (kind && element.dataset.kind !== kind) element.dataset.kind = kind
  }
}

/** 解析实体语义并直接写入 DOM；返回解析结果便于调用方联动其它节点。 */
export function applyValueSemantics(
  element: { dataset?: DOMStringMap; classList?: DOMTokenList } | null | undefined,
  input: ValueSemanticsInput,
): ValueSemantics {
  const semantics = resolveEntityValueSemantics(input)
  setValueTone(element, semantics.tone, semantics.kind)
  return semantics
}

/** 根据明确状态映射一个 tone，供非实体类读数（固定状态文本/布尔开关）复用。 */
export function toneFromState(state: string): ValueTone {
  return resolveEntityValueSemantics({ state }).tone
}

/** 电视 / 音箱等媒体面板的状态文案语义：播放中 info、暂停 warning、已开启 active、空闲/关闭 muted、错误 danger。 */
export function resolveMediaStatusTone(statusText: string, available = true, on = false): ValueTone {
  if (!available) return 'muted'
  if (/错误|失败|不可用|离线|未连接|失联/.test(statusText)) return 'danger'
  if (/暂停/.test(statusText)) return 'warning'
  if (/播放中|正在播放/.test(statusText)) return 'info'
  if (/已开启|开机|开启中/.test(statusText)) return 'active'
  if (/空闲|待机|已关闭|关闭/.test(statusText)) return 'muted'
  return on ? 'active' : 'muted'
}
