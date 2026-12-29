/** 2D 控件点按 / 双击 / 长按独立动作（上游 `independent-actions.js`）。

目标可以是脚本 / 场景 / 自动化 / 辅助元素 / 开关 / 按钮 / 数字 / 选择 / 文本 /
日期时间 / 计数器 / 定时器；`validateTarget` 校验操作与参数，`independentCommand`
把目标转换成 HA 服务调用。
 */

import { SCRIPT_GESTURES, isScriptTarget, scriptTarget, setScriptTarget, supportsScriptActions } from './script-actions'

export const ACTION_KINDS: Record<string, [string, Record<string, string>]> = {
  script: ['脚本', { turn_on: '执行脚本' }],
  scene: ['场景', { turn_on: '激活场景' }],
  automation: [
    '自动化',
    {
      trigger: '执行一次',
      turn_on: '启用',
      turn_off: '停用',
      toggle: '切换启停',
    },
  ],
  input_button: ['辅助按钮', { press: '按下' }],
  button: ['按钮', { press: '按下' }],
  input_boolean: ['辅助开关', { toggle: '切换', turn_on: '开启', turn_off: '关闭' }],
  switch: ['开关', { toggle: '切换', turn_on: '开启', turn_off: '关闭' }],
  input_number: [
    '辅助数字',
    {
      set_value: '设置数值',
      increment: '增加一步',
      decrement: '减少一步',
    },
  ],
  input_select: [
    '辅助选择',
    {
      select_option: '指定选项',
      select_previous: '上一项',
      select_next: '下一项',
    },
  ],
  input_text: ['辅助文本', { set_value: '设置文本' }],
  input_datetime: ['辅助日期时间', { set_datetime: '设置日期时间' }],
  counter: [
    '计数器',
    {
      increment: '增加',
      decrement: '减少',
      reset: '重置',
      set_value: '设置数值',
    },
  ],
  timer: ['定时器', { start: '开始', pause: '暂停', cancel: '取消', finish: '结束' }],
}

export interface ActionTarget {
  entityId: string
  operation: string
  data?: Record<string, any>
}

export interface ActionOptions {
  min?: number | null
  minimum?: number | null
  max?: number | null
  maximum?: number | null
  step?: number | null
  mode?: string | null
  options?: string[] | null
  has_date?: boolean | null
  has_time?: boolean | null
}

export function actionDomain(entityId: unknown): string {
  if (typeof entityId !== 'string' || entityId.length > 255 || !/^[a-z_]+\.[a-z0-9_]+$/.test(entityId)) return ''
  const domain = entityId.split('.')[0]
  return Object.hasOwn(ACTION_KINDS, domain) ? domain : ''
}

export function gestureTarget(owner: any, trigger: string): ActionTarget | null {
  if (!supportsScriptActions(owner) || !Object.hasOwn(SCRIPT_GESTURES, trigger)) return null
  const script = scriptTarget(owner, trigger)
  if (script) return { entityId: script, operation: 'turn_on', data: {} }
  const target = owner.independentActions?.[trigger]
  return target ? structuredClone(target) : null
}

export function hasGestureTargets(owner: any): boolean {
  return !!(
    (owner?.scriptActions || owner?.independentActions) &&
    Object.keys(SCRIPT_GESTURES).some((trigger) => gestureTarget(owner, trigger))
  )
}

export function setGestureTarget(owner: any, trigger: string, target: ActionTarget | null): void {
  if (target) validateTarget(target)
  setScriptTarget(owner, trigger, target && isScriptTarget(target.entityId) ? target.entityId : '')
  const independentActions: Record<string, ActionTarget> = { ...(owner.independentActions || {}) }
  if (target && !isScriptTarget(target.entityId)) independentActions[trigger] = structuredClone(target)
  else delete independentActions[trigger]
  if (Object.keys(independentActions).length) owner.independentActions = independentActions
  else delete owner.independentActions
}

export function validateTarget({ entityId, operation, data = {} }: ActionTarget, options: ActionOptions = {}): string {
  const domain = actionDomain(entityId)
  if (!domain || !Object.hasOwn(ACTION_KINDS[domain][1], operation)) {
    throw new Error('实体不支持这个动作。')
  }
  const keys = Object.keys(data || {})
  const single = (key: string) => keys.length === 1 && keys[0] === key
  const { value } = data || {}
  let valid = keys.length === 0
  if (operation === 'trigger') {
    valid = single('skip_condition') && typeof data.skip_condition === 'boolean'
  }
  if (domain === 'automation' && operation === 'turn_off') {
    valid = single('stop_actions') && typeof data.stop_actions === 'boolean'
  }
  if (operation === 'set_value') {
    valid =
      single('value') &&
      (domain === 'input_text'
        ? typeof value === 'string' && [...value].length <= 255
        : domain === 'counter' || Number.isInteger(value)
          ? Number.isSafeInteger(value)
          : Number.isFinite(value))
    const size = domain === 'input_text' && valid ? [...value].length : value
    const minimum = options.min ?? options.minimum
    const maximum = options.max ?? options.maximum
    if (domain === 'input_text' && options.mode === 'password') {
      throw new Error('密码型辅助文本不支持保存到仪表盘。')
    }
    if (valid && ((minimum != null && size < minimum) || (maximum != null && size > maximum))) {
      throw new Error('超出实体允许的范围。')
    }
  }
  if (operation === 'select_option') {
    valid =
      single('option') && typeof data.option === 'string' && data.option.length > 0 && [...data.option].length <= 255
    if (Array.isArray(options.options) && !options.options.includes(data.option)) {
      throw new Error('选项已失效，请重新选择。')
    }
  }
  if (operation === 'set_datetime') {
    if (options.has_date === true && options.has_time === true && !single('datetime')) {
      throw new Error('请同时设置日期和时间。')
    }
    const validTime = (time: string) => /^([01]\d|2[0-3]):[0-5]\d:[0-5]\d$/.test(time)
    const validDate = (date: string) =>
      /^\d{4}-\d\d-\d\d$/.test(date) &&
      !date.startsWith('0000') &&
      Number.isFinite(Date.parse(date)) &&
      new Date(date).toISOString().slice(0, 10) === date
    valid =
      (single('date') && validDate(data.date)) ||
      (single('time') && validTime(data.time)) ||
      (single('datetime') &&
        typeof data.datetime === 'string' &&
        data.datetime.length === 19 &&
        data.datetime[10] === ' ' &&
        validDate(data.datetime.slice(0, 10)) &&
        validTime(data.datetime.slice(11)))
    if ((options.has_date === false && !single('time')) || (options.has_time === false && !single('date'))) {
      valid = false
    }
  }
  if (operation === 'start' && keys.length) {
    valid = single('duration') && Number.isInteger(data.duration) && data.duration > 0 && data.duration <= 2147483647
  }
  if (!valid) throw new Error('请检查动作参数。')
  return domain
}

export function independentCommand(
  target: ActionTarget,
  entityState?: any,
): { domain: string; service: string; data: Record<string, any> } {
  const state = entityState?.newState || entityState
  const domain = validateTarget(target, state?.attributes)
  let operation = target.operation
  let data: Record<string, any> = { ...(target.data || {}) }
  if (operation === 'toggle') {
    if (domain !== 'automation') return { domain: 'homeassistant', service: operation, data }
    if (!['on', 'off'].includes(state?.state)) throw new Error('自动化当前状态未知。')
    operation = state.state === 'on' ? 'turn_off' : 'turn_on'
    if (operation === 'turn_off') data = { stop_actions: false }
  }
  return { domain, service: operation, data }
}

const SWITCH_SCENE_DOMAINS = new Set([
  'switch',
  'input_boolean',
  'light',
  'fan',
  'climate',
  'media_player',
  'water_heater',
  'automation',
  'remote',
  'humidifier',
  'siren',
])
const SCENE_ONLY_DOMAINS = new Set(['script', 'scene', 'button', 'input_button'])

function climateCapabilities(entityState: any) {
  const state = entityState?.newState ?? entityState
  const attributes = state?.attributes || {}
  const available = !!state?.state && !['unknown', 'unavailable'].includes(state.state)
  const hvacModes: string[] = Array.isArray(attributes.hvac_modes)
    ? attributes.hvac_modes.filter((mode: any) => typeof mode === 'string')
    : []
  const features = Number(attributes.supported_features)
  const hasNativePower = Number.isInteger(features) && (features & 128) !== 0
  const canTurnOn = available && (hasNativePower || hvacModes.some((mode) => mode !== 'off') || hvacModes.length === 0)
  const canTurnOff = available && (hasNativePower || hvacModes.includes('off') || hvacModes.length === 0)
  return { available, canTurnOn, canTurnOff }
}

function waterHeaterCapabilitiesLite(entityState: any) {
  const state = entityState?.newState ?? entityState
  const attributes = state?.attributes || {}
  const available = !!state?.state && !['unknown', 'unavailable'].includes(state.state)
  const modes: string[] = Array.isArray(attributes.operation_list)
    ? attributes.operation_list.filter((mode: any) => typeof mode === 'string' && mode.trim())
    : []
  const features = Number(attributes.supported_features)
  const hasNativePower = Number.isInteger(features) && (features & 8) !== 0
  const nonOffModes = modes.filter((mode) => mode !== 'off')
  const canTurnOn = available && (hasNativePower || nonOffModes.length > 0 || modes.length === 0)
  const canTurnOff = available && (hasNativePower || modes.includes('off') || modes.length === 0)
  return { available, canTurnOn, canTurnOff, nativePower: hasNativePower, modes }
}

export function sceneModes(entityId: string, entityState?: any): Array<'scene' | 'switch'> {
  if (!entityId) return ['scene', 'switch']
  const domain = entityId.split('.')[0]
  const state = entityState?.newState ?? entityState
  if (state && (domain === 'climate' || domain === 'water_heater')) {
    const waterHeater = domain === 'water_heater'
    const caps = waterHeater ? waterHeaterCapabilitiesLite(state) : climateCapabilities(state)
    if (!caps.available || !caps.canTurnOn) return []
    if (
      waterHeater &&
      !(caps as any).nativePower &&
      (caps as any).modes.filter((mode: string) => mode !== 'off').length !== 1
    ) {
      return []
    }
    return caps.canTurnOff ? ['switch', 'scene'] : ['scene']
  }
  return SWITCH_SCENE_DOMAINS.has(domain) ? ['switch', 'scene'] : SCENE_ONLY_DOMAINS.has(domain) ? ['scene'] : []
}

export function sceneModeHint(entityId: string, mode: string, entityState?: any): string {
  if (!entityId) {
    return '可绑定开关或情景实体。数值、选项等请在独立动作中设置。'
  }
  if (!sceneModes(entityId, entityState).includes(mode as any)) {
    return '该实体不支持当前模式。请更换模式或使用独立动作。'
  }
  if (entityId.startsWith('automation.')) {
    return mode === 'switch' ? '切换启停，允许正在运行的动作完成。' : '执行一次，检查自动化条件。'
  }
  return mode === 'switch' ? '点击切换，状态跟随设备。' : '点击执行，短暂反馈后恢复。'
}
