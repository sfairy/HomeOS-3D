/** 设备面板共享原语：纯函数/常量，无领域内回边依赖。 */

/** 指示灯「正常」色：设备状态、NAS、音响、电视共用同一处来源，避免各写一份字面量。 */
export const DEVICE_STATUS_NORMAL_COLOR = '#43ce82'

const deviceClassLabels = {
  door: ['打开', '关闭'],
  garage_door: ['打开', '关闭'],
  window: ['打开', '关闭'],
  opening: ['打开', '关闭'],
  moisture: ['有漏水', '无漏水'],
  problem: ['有故障', '无故障'],
  safety: ['不安全', '安全'],
  smoke: ['有烟雾', '无烟雾'],
  gas: ['有气体', '无气体'],
  tamper: ['被拆动', '未拆动'],
  carbon_monoxide: ['有一氧化碳', '无一氧化碳'],
  connectivity: ['在线', '离线'],
  plug: ['已插电', '未插电'],
  power: ['有电', '无电'],
  battery: ['电量低', '电量正常'],
  battery_charging: ['充电', '未充电'],
  lock: ['未锁定', '已锁定'],
  running: ['运行', '停止'],
  moving: ['移动', '静止'],
  occupancy: ['有人', '无人'],
  presence: ['有人', '无人'],
  motion: ['有移动', '无移动'],
  vibration: ['有振动', '无振动'],
  sound: ['有声音', '无声音'],
  light: ['有光', '无光'],
  heat: ['过热', '正常'],
  cold: ['过冷', '正常'],
  update: ['有更新', '无更新'],
}

export const stateLabels = {
  on: '开启',
  off: '关闭',
  open: '打开',
  closed: '关闭',
  online: '在线',
  offline: '离线',
  normal: '正常',
  fault: '故障',
  error: '错误',
}
/** 实体描述来自 Home Assistant 的实体注册表，字段既有 camelCase 也有 snake_case，且 attributes 是自由字典，所以这里显式声明两个命名变体。 */
export type EntityDescriptor = {
  entityId?: unknown
  entity_id?: unknown
  deviceClass?: unknown
  device_class?: unknown
  attributes?: Record<string, any>
}
export function deviceStatusChoices(entityDescriptor: EntityDescriptor = {}, stateUpdate: any) {
  const newState = stateUpdate?.newState || stateUpdate,
    entityDomain = String(entityDescriptor.entityId || entityDescriptor.entity_id || '').split('.')[0],
    stateAttributes = {
      ...entityDescriptor.attributes,
      ...newState?.attributes,
    },
    deviceClass = stateAttributes.device_class || entityDescriptor.deviceClass || entityDescriptor.device_class
  if (
    ['binary_sensor', 'switch', 'input_boolean', 'light', 'fan', 'remote', 'siren', 'humidifier'].includes(entityDomain)
  ) {
    const choiceLabels =
      entityDomain === 'binary_sensor' ? (deviceClassLabels as any)[deviceClass] || ['开启', '关闭'] : ['开启', '关闭']
    return {
      options: ['on', 'off'].map((choiceValue, choiceIndex) => ({
        value: choiceValue,
        label: choiceLabels[choiceIndex],
      })),
      reminderValue:
        entityDomain === 'binary_sensor' && ['connectivity', 'plug', 'power'].includes(deviceClass) ? 'off' : 'on',
    }
  }
  const optionValues = stateAttributes.options
  return !Array.isArray(optionValues) ||
    optionValues.length !== 2 ||
    new Set(optionValues).size !== 2 ||
    optionValues.some(
      (candidateOption) =>
        typeof candidateOption != 'string' ||
        !candidateOption.trim() ||
        ['unknown', 'unavailable'].includes(candidateOption),
    )
    ? null
    : {
        options: optionValues.map((optionValue) => ({
          value: optionValue,
          label: (stateLabels as any)[optionValue] || optionValue,
        })),
        reminderValue: optionValues[0],
      }
}
export function haNumber(rawValue: any) {
  if (typeof rawValue == 'string') {
    if (((rawValue = rawValue.trim()), !/^[+-]?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:[eE][+-]?[0-9]+)?$/.test(rawValue)))
      return null
    rawValue = Number(rawValue)
  }
  return typeof rawValue == 'number' && Number.isFinite(rawValue) ? rawValue : null
}
export function attributesOf(entityState: any) {
  const attributes = entityState?.attributes
  return attributes && typeof attributes == 'object' && !Array.isArray(attributes) ? attributes : {}
}
export function featureFlags(attributes: any) {
  const parsedFeatures = haNumber(attributes.supported_features)
  return Number.isInteger(parsedFeatures) && parsedFeatures! >= 0 && parsedFeatures! <= 2147483647
    ? (parsedFeatures as number)
    : 0
}
export const stringOptions = (values: any) =>
    Array.isArray(values) ? [...new Set(values.filter((value) => typeof value == 'string' && value.trim()))] : [],
  brightnessModes = new Set(['brightness', 'color_temp', 'hs', 'xy', 'rgb', 'rgbw', 'rgbww', 'white'])
/** 无状态动作实体：`unknown` 表示"可执行"而不是离线。 */
const STATELESS_ACTION_DOMAINS = new Set(['button', 'input_button', 'scene'])
/** 只在"有调用记录"时才有状态的服务域：`unknown` 属于正常态。 */
const STATELESS_SERVICE_DOMAINS = new Set([
  'ai_task',
  'notify',
  'tts',
  'stt',
  'wake_word',
  'infrared',
  'radio_frequency',
  'conversation',
])

/**
 * 附加面板是否需要整体重建。
 *
 * 只比较"会改变控件结构"的字段：换设备、进入/退出编辑、实体可用性翻转、
 * 能力位变化。状态值本身变化不触发重建，交给面板的 update 增量刷新。
 */
export function extraContextChanged(previousContext: any, nextContext: any) {
  const signatureOf = (context: any) => {
    const liveState = context?.state?.newState || context?.state
    const attributes = attributesOf(liveState)
    const domain = String(context?.item?.entityId || '').split('.')[0]
    const statelessUnknown =
      liveState?.state === 'unknown' &&
      ((STATELESS_ACTION_DOMAINS.has(domain) && liveState.available !== false) ||
        (STATELESS_SERVICE_DOMAINS.has(domain) && liveState.availabilityReason === 'unknown'))
    return [
      context?.item?.id,
      context?.item?.entityId,
      !!context?.editing,
      context?.item?.modelAvailable !== false,
      liveState?.available !== false || statelessUnknown,
      statelessUnknown
        ? 'ready'
        : ['unknown', 'unavailable'].includes(liveState?.state)
          ? liveState.state
          : liveState
            ? 'ready'
            : 'missing',
      attributes.supported_features,
      attributes.supported_color_modes,
    ]
  }
  return JSON.stringify(signatureOf(previousContext)) !== JSON.stringify(signatureOf(nextContext))
}

export function fanCapabilities(attributes: any) {
  const flags = featureFlags(attributes),
    unversioned = !Object.hasOwn(attributes, 'supported_features')
  return {
    canTurnOn: unversioned || !!(flags! & 32),
    canTurnOff: unversioned || !!(flags! & 16),
    percentageSupported: unversioned ? haNumber(attributes.percentage) !== null : !!(flags! & 1),
    oscillatingSupported: !!(flags! & 2),
    directionSupported: !!(flags! & 4),
    presetModes: unversioned || flags! & 8 ? stringOptions(attributes.preset_modes) : [],
  }
}
