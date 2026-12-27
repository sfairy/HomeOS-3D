/** 即时消息墙运行时逻辑（纯函数，不依赖 DOM） */

/** 自动模式下监听的控制类实体域（与源 EVENT_LOG_OVERLAY_DOMAINS 对齐）。 */
export const EVENT_LOG_WALL_AUTO_DOMAINS = [
  'light',
  'switch',
  'fan',
  'climate',
  'binary_sensor',
  'lock',
  'cover',
  'media_player',
  'vacuum',
  'water_heater',
  'alarm_control_panel',
] as const

/** 即时消息墙可展示的实体域：控制类自动白名单 + 手动模式允许指定的 sensor。 */
export const EVENT_LOG_WALL_DOMAINS = [...EVENT_LOG_WALL_AUTO_DOMAINS, 'sensor'] as const

const EVENT_LOG_WALL_DOMAIN_SET = new Set<string>(EVENT_LOG_WALL_DOMAINS)
const EVENT_LOG_WALL_AUTO_DOMAIN_SET = new Set<string>(EVENT_LOG_WALL_AUTO_DOMAINS)

/** 相同事件指纹 / 相同「实体 + 标签」的去重时间窗（毫秒）。 */
const EVENT_LOG_WALL_DEDUP_MS = 2000

/** 去重表容量上限，超过后清理过期键，避免内存无限增长。 */
const EVENT_LOG_WALL_DEDUP_MAX_KEYS = 200

/** 自动监听模式下最多订阅的实体数量（避免逼近渲染器 1000 订阅上限）。 */
export const EVENT_LOG_WALL_AUTO_ENTITY_LIMIT = 400

interface EventLogEntityRef {
  entityId?: unknown
  entity_id?: unknown
  domain?: unknown
}

/** 把未知入参收窄成实体引用：非对象一律当空引用处理。 */
function toEventLogEntityRef(value: unknown): EventLogEntityRef {
  return value !== null && typeof value === 'object' ? (value as EventLogEntityRef) : {}
}

/** 取第一个非空字符串字段（`entityId` / `entity_id` 两种写法混用，按声明顺序兜底）。 */
function firstEntityRefText(source: EventLogEntityRef, keys: readonly (keyof EventLogEntityRef)[]): string {
  for (const key of keys) {
    const raw = source[key]
    if (typeof raw === 'string' && raw) return raw
  }
  return ''
}

/** 从实体对象或实体 id 解析域名（对象优先取显式 `domain`，否则取 id 前缀）。 */
function eventLogWallDomainOf(entityRef: unknown): string {
  if (typeof entityRef === 'string') {
    return entityRef.split('.', 1)[0].toLowerCase()
  }
  const ref = toEventLogEntityRef(entityRef)
  const declaredDomain = firstEntityRefText(ref, ['domain']).trim().toLowerCase()
  if (declaredDomain) return declaredDomain
  return firstEntityRefText(ref, ['entityId', 'entity_id']).split('.', 1)[0].toLowerCase()
}

/** 该实体是否属于即时消息墙可展示的域（含手动指定的 sensor）。 */
export function isEventLogWallDomain(entityRef: unknown): boolean {
  return EVENT_LOG_WALL_DOMAIN_SET.has(eventLogWallDomainOf(entityRef))
}

/** 该实体是否属于自动模式订阅的控制类域（不含 sensor，避免高频传感器挤占 400 个订阅预算）。 */
export function isEventLogWallAutoDomain(entityRef: unknown): boolean {
  return EVENT_LOG_WALL_AUTO_DOMAIN_SET.has(eventLogWallDomainOf(entityRef))
}

/** 自动模式下不参与消息墙的二进制传感器来源平台：NAS / HA 插件运行态 / 日出 / 天气预警等基础设施遥测。 */
const EVENT_LOG_WALL_AUTO_NOISE_BINARY_SENSOR_PLATFORMS = new Set(['fnos', 'hassio', 'sun', 'china_weather', 'backup'])

/** 该实体是否属于自动模式下应忽略的基础设施噪声（目前仅收敛 binary_sensor 的来源平台）。 */
function isEventLogWallAutoNoiseEntity(entityRef: unknown, metadata?: Record<string, unknown> | null): boolean {
  if (eventLogWallDomainOf(entityRef) !== 'binary_sensor') return false
  const platform = String(toEventLogEntityMetadata(metadata).platform ?? '')
    .trim()
    .toLowerCase()
  return EVENT_LOG_WALL_AUTO_NOISE_BINARY_SENSOR_PLATFORMS.has(platform)
}

/** 自动模式是否应订阅/展示该实体：控制类域且非基础设施噪声。 */
export function isEventLogWallAutoEntity(entityRef: unknown, metadata?: Record<string, unknown> | null): boolean {
  return isEventLogWallAutoDomain(entityRef) && !isEventLogWallAutoNoiseEntity(entityRef, metadata)
}

/** 复用 modules 侧的属性白名单真源（ATTR_CHANGE_TRIGGERS 同时被后端 event-log-tier-util 对齐）：域名单只允许这一份，消息墙不另抄一张。 */
import {
  ATTR_CHANGE_TRIGGERS,
  describeAttrChange as describeAttrChangeCore,
} from '@/modules/entities/model/control-attr-change'
import { formatEntityAttrValueText } from '@/modules/entities/model/attr-format'
import { formatNumericValue, parseChartNumeric } from './line-chart-runtime'

/** 该域是否有属性白名单（无 → 共享实现必返回 null，可提前跳过 JSON 深比较）。 */
function hasEventLogAttrTriggers(domain: string): boolean {
  return Boolean(ATTR_CHANGE_TRIGGERS[domain])
}

/** 常见枚举属性值 → 中文标签。 */
const ATTR_VALUE_LABELS: Record<string, string> = {
  auto: '自动',
  high: '高',
  medium: '中',
  middle: '中',
  low: '低',
  silent: '静音',
  strong: '强力',
  on: '开',
  off: '关',
  cool: '制冷',
  heat: '制热',
  heat_cool: '自动',
  dry: '除湿',
  fan_only: '送风',
  horizontal: '水平',
  vertical: '垂直',
  both: '双向',
  swing: '摆动',
  open: '打开',
  closed: '关闭',
  opening: '打开中',
  closing: '关闭中',
  locked: '已上锁',
  unlocked: '已解锁',
}

/** HA state 值 → 中文短标签。 */
const STATE_LABELS: Record<string, string> = {
  on: '开启',
  off: '关闭',
  open: '打开',
  closed: '关闭',
  opening: '打开中',
  closing: '关闭中',
  locked: '已上锁',
  unlocked: '已解锁',
  locking: '上锁中',
  unlocking: '解锁中',
  jammed: '卡住',
  playing: '播放中',
  paused: '已暂停',
  idle: '空闲',
  standby: '待机',
  docked: '已回充',
  cleaning: '清扫中',
  returning: '返回中',
  error: '异常',
  unavailable: '不可用',
  unknown: '未知',
  detected: '检测到',
  clear: '正常',
  wet: '潮湿',
  home: '在家',
  not_home: '离家',
  heating: '制热',
  cooling: '制冷',
  drying: '除湿',
  fan: '送风',
  heat: '制热',
  cool: '制冷',
  dry: '除湿',
  fan_only: '送风',
  auto: '自动',
  heat_cool: '自动',
  triggered: '已触发',
  armed_away: '离家布防',
  armed_home: '在家布防',
  armed_night: '夜间布防',
  disarmed: '已撤防',
}

/** binary_sensor 按 device_class 区分状态文案与语义色令牌。 */
const BINARY_SENSOR_PRESENTATION: Record<string, { on: string; off: string; onTone: string; offTone: string }> = {
  moisture: { on: '检测到漏水', off: '干燥', onTone: 'alert', offTone: 'success' },
  smoke: { on: '检测到烟雾', off: '正常', onTone: 'alert', offTone: 'success' },
  gas: { on: '检测到燃气', off: '正常', onTone: 'warning', offTone: 'success' },
  carbon_monoxide: { on: '检测到一氧化碳', off: '正常', onTone: 'alert', offTone: 'success' },
  safety: { on: '异常', off: '安全', onTone: 'alert', offTone: 'success' },
  problem: { on: '异常', off: '正常', onTone: 'alert', offTone: 'success' },
  heat: { on: '检测到高温', off: '正常', onTone: 'alert', offTone: 'success' },
  tamper: { on: '被破坏', off: '正常', onTone: 'alert', offTone: 'success' },
  cold: { on: '检测到低温', off: '正常', onTone: 'warning', offTone: 'success' },
  battery: { on: '电量低', off: '电量正常', onTone: 'warning', offTone: 'success' },
  update: { on: '有更新', off: '已是最新', onTone: 'warning', offTone: 'success' },
  connectivity: { on: '在线', off: '离线', onTone: 'success', offTone: 'alert' },
  door: { on: '打开', off: '关闭', onTone: 'on', offTone: 'off' },
  window: { on: '打开', off: '关闭', onTone: 'on', offTone: 'off' },
  garage_door: { on: '打开', off: '关闭', onTone: 'on', offTone: 'off' },
  opening: { on: '打开', off: '关闭', onTone: 'on', offTone: 'off' },
  motion: { on: '检测到移动', off: '无人移动', onTone: 'on', offTone: 'off' },
  occupancy: { on: '有人', off: '无人', onTone: 'on', offTone: 'off' },
  presence: { on: '有人', off: '无人', onTone: 'on', offTone: 'off' },
  running: { on: '运行中', off: '未运行', onTone: 'on', offTone: 'off' },
  power: { on: '有电', off: '断电', onTone: 'on', offTone: 'off' },
  plug: { on: '已插入', off: '未插入', onTone: 'on', offTone: 'off' },
  lock: { on: '已上锁', off: '已解锁', onTone: 'success', offTone: 'warning' },
  light: { on: '检测到光照', off: '无光照', onTone: 'on', offTone: 'off' },
  sound: { on: '检测到声音', off: '安静', onTone: 'on', offTone: 'off' },
  vibration: { on: '检测到振动', off: '静止', onTone: 'on', offTone: 'off' },
}

const BINARY_ON_STATES = new Set([
  'on',
  'true',
  'detected',
  'open',
  'wet',
  'occupied',
  'present',
  'home',
  'cleaning',
  'locked',
  'running',
  'active',
  'triggered',
  'unsafe',
])

const BINARY_OFF_STATES = new Set([
  'off',
  'false',
  'clear',
  'closed',
  'dry',
  'not_home',
  'not_detected',
  'absent',
  'away',
  'idle',
  'vacant',
  'ok',
  'safe',
  'normal',
  'unlocked',
])

function binarySensorDeviceClass(attributes: Record<string, unknown> | undefined | null): string {
  return String(attributes?.device_class ?? '')
    .trim()
    .toLowerCase()
}

/** state 值 → 中文短标签（binary_sensor 按 device_class 使用领域文案）。 */
function resolveEventLogStateLabel(state: unknown, attributes?: Record<string, unknown> | null, domain = ''): string {
  const normalizedState = String(state ?? '')
    .trim()
    .toLowerCase()
  if (!normalizedState) return ''
  if (domain === 'binary_sensor') {
    const presentation = BINARY_SENSOR_PRESENTATION[binarySensorDeviceClass(attributes)]
    if (presentation) {
      if (BINARY_ON_STATES.has(normalizedState)) return presentation.on
      if (BINARY_OFF_STATES.has(normalizedState)) return presentation.off
    }
    if (BINARY_ON_STATES.has(normalizedState)) return STATE_LABELS[normalizedState] || '检测到'
    if (BINARY_OFF_STATES.has(normalizedState)) return STATE_LABELS[normalizedState] || '正常'
  }
  return STATE_LABELS[normalizedState] || String(state ?? '')
}

/** sensor 状态值附带实体单位（按 HA 精度口径格式化）。 */
function formatEventLogSensorState(state: string, attributes?: Record<string, unknown> | null): string {
  const numericValue = parseChartNumeric(state)
  if (!Number.isFinite(numericValue)) return state
  const unit = String(attributes?.unit_of_measurement ?? '').trim()
  return formatNumericValue(numericValue, 'auto') + (unit ? ' ' + unit : '')
}

/** binary_sensor 语义色令牌。 */
function resolveBinarySensorColorToken(state: string, attributes?: Record<string, unknown> | null): string {
  const normalizedState = String(state || '')
    .trim()
    .toLowerCase()
  if (normalizedState === 'unavailable') return 'alert'
  if (normalizedState === 'unknown') return 'muted'
  const presentation = BINARY_SENSOR_PRESENTATION[binarySensorDeviceClass(attributes)]
  if (presentation) {
    if (BINARY_ON_STATES.has(normalizedState)) return presentation.onTone
    if (BINARY_OFF_STATES.has(normalizedState)) return presentation.offTone
  }
  if (BINARY_ON_STATES.has(normalizedState)) return 'on'
  if (BINARY_OFF_STATES.has(normalizedState)) return 'off'
  return 'muted'
}

/** 把属性原始值格式化为可读文案（单位取自实体属性，不再硬编码 °C / % / 255）。 */
function formatAttrValueText(key: string, value: unknown, attrs: Record<string, unknown> = {}): string {
  if (value === null || value === undefined || value === '') return '—'
  if (typeof value === 'boolean') return value ? '开' : '关'
  if (Array.isArray(value)) {
    const numericValues = value.filter((entry) => typeof entry === 'number')
    if (numericValues.length === value.length && numericValues.length >= 2)
      return String(key).includes('color') || key === 'rgb_color' || key === 'hs_color'
        ? '自定义'
        : numericValues.join(', ')
    return value.map((entry) => String(entry)).join(', ')
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return '—'
    return formatEntityAttrValueText(key, value, attrs)
  }
  if (typeof value === 'string') {
    const numericValue = parseChartNumeric(value)
    if (Number.isFinite(numericValue) && /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(value.trim())) {
      return formatEntityAttrValueText(key, numericValue, attrs)
    }
  }
  const text = String(value).trim()
  return ATTR_VALUE_LABELS[text.toLowerCase()] || text
}

/** 比较新旧属性，返回首个变化的控制属性描述（如「风速 自动 → 高」）。白名单与控制流复用共享实现，仅注入本文件的紧凑值格式化口径；无白名单域 / 无变化返回 null。 */
function describeEventLogAttrChange(
  entityId: string,
  oldAttributes: Record<string, unknown> | undefined | null,
  newAttributes: Record<string, unknown> | undefined | null,
): string | null {
  if (!hasEventLogAttrTriggers(eventLogWallDomainOf(entityId))) return null
  return describeAttrChangeCore(entityId, oldAttributes ?? undefined, newAttributes ?? undefined, formatAttrValueText)
}

/** 状态快照最小形状：运行时 states Map 中可能包裹一层 newState。 */
type StateSnapshot = { state?: unknown; attributes?: Record<string, unknown> } | null | undefined

/** 网络数据量 / 速率单位（路由器、NAS 等上报的累计字节与吞吐量）：大小写不敏感。 */
const NETWORK_DATA_UNIT_PATTERN =
  /^(?:[kmgtpezy]?i?b(?:ytes?)?(?:\/s|ps)?|[kmgtpezy]?(?:bit|bits)(?:\/s)?|字节(?:\/秒)?|比特(?:\/秒)?)$/i

/** HA 的网络数据类 device_class。 */
const NETWORK_DATA_DEVICE_CLASSES = new Set(['data_size', 'data_rate', 'bandwidth', 'throughput'])

/** 单位缺失 / 非标准时按实体 id 与展示名兜底识别（只收网络上下行/累计/吞吐相关词，避免误伤风速等普通速度传感器）。 */
const NETWORK_DATA_NAME_HINTS = [
  '上传速率',
  '下载速率',
  '上传速度',
  '下载速度',
  '累计上传',
  '累计下载',
  '上传流量',
  '下载流量',
  '实时流量',
  '网速',
  '网络速率',
  '网络流量',
  'upload_speed',
  'download_speed',
  'upload_rate',
  'download_rate',
  'upload_throughput',
  'download_throughput',
  'upload_total',
  'download_total',
  'network_speed',
  'network_traffic',
  'network_throughput',
  'net_speed',
  'speed_top5',
  'throughput',
]

/** 功率 / 电量单位（W、kW、Wh、kWh 等）：大小写不敏感。 */
const POWER_UNIT_PATTERN = /^(?:[kmµunp]?(?:w|va|var)|[kmgt]?wh|瓦|千瓦|瓦时|千瓦时|度)$/i

/** HA 的功率 / 电量类 device_class。 */
const POWER_DEVICE_CLASSES = new Set([
  'power',
  'energy',
  'apparent_power',
  'reactive_power',
  'reactive_energy',
  'energy_storage',
])

/** 单位缺失 / 非标准时按实体 id 与展示名兜底识别功率 / 电量类传感器。 */
const POWER_NAME_HINTS = ['功率', '耗电量', '用电量', 'electric_power', 'power_consumption', 'realtimepower', 'wattage']

/** 汇总传感器用于关键词兜底的实体 id / 展示名文本（统一小写）。 */
function eventLogWallSensorSearchableText(
  entityRef: unknown,
  attributes: Record<string, unknown>,
  metadata: Record<string, unknown> | null | undefined,
): string {
  const metadataText = toEventLogEntityMetadata(metadata)
  return [
    typeof entityRef === 'string'
      ? entityRef
      : firstEntityRefText(toEventLogEntityRef(entityRef), ['entityId', 'entity_id']),
    attributes.friendly_name,
    metadataText.name,
    metadataText.originalName,
  ]
    .filter((text): text is string => typeof text === 'string' && text.trim().length > 0)
    .map((text) => text.toLowerCase())
    .join(' ')
}

/** 该传感器是否属于网络数据量 / 速率类指标（路由器、NAS、宽带用量等高频刷屏项）。 */
export function isEventLogWallNetworkDataMetric(
  entityRef: unknown,
  stateSnapshot?: StateSnapshot,
  metadata?: Record<string, unknown> | null,
): boolean {
  if (eventLogWallDomainOf(entityRef) !== 'sensor') return false
  const attributes = stateSnapshot?.attributes || {}
  const unit = String(attributes.unit_of_measurement ?? '').trim()
  if (unit && NETWORK_DATA_UNIT_PATTERN.test(unit)) return true
  if (NETWORK_DATA_DEVICE_CLASSES.has(binarySensorDeviceClass(attributes))) return true
  const searchableText = eventLogWallSensorSearchableText(entityRef, attributes, metadata)
  return NETWORK_DATA_NAME_HINTS.some((hint) => searchableText.includes(hint))
}

/** 该传感器是否属于功率 / 电量类指标（设备功率、耗电量等高频刷屏项）。 */
export function isEventLogWallPowerMetric(
  entityRef: unknown,
  stateSnapshot?: StateSnapshot,
  metadata?: Record<string, unknown> | null,
): boolean {
  if (eventLogWallDomainOf(entityRef) !== 'sensor') return false
  const attributes = stateSnapshot?.attributes || {}
  const unit = String(attributes.unit_of_measurement ?? '').trim()
  if (unit && POWER_UNIT_PATTERN.test(unit)) return true
  if (POWER_DEVICE_CLASSES.has(binarySensorDeviceClass(attributes))) return true
  const searchableText = eventLogWallSensorSearchableText(entityRef, attributes, metadata)
  return POWER_NAME_HINTS.some((hint) => searchableText.includes(hint))
}

/** 运行时状态记录：宿主两处写法并存 —— 直接一层 `state`，或包一层 `newState`。 */
interface StateRecordEntry {
  newState?: unknown
  state?: unknown
  attributes?: Record<string, unknown>
}

/** 把未知入参收窄成状态记录（非对象 → null，不再 `as any` 直穿）。 */
function toStateRecordEntry(value: unknown): StateRecordEntry | null {
  return value !== null && typeof value === 'object' ? (value as StateRecordEntry) : null
}

/** 从运行时状态记录中取出真正的状态快照（兼容 `{ newState }` 包裹）。 */
export function resolveStateSnapshot(stateEntry: unknown): StateSnapshot {
  const entry = toStateRecordEntry(stateEntry)
  if (!entry) return null
  const wrapped = toStateRecordEntry(entry.newState)
  if (wrapped) return wrapped
  return { state: entry.state, attributes: entry.attributes }
}

/** 状态变更解析结果。 */
interface EventLogStateChangeResolved {
  state: string
  attrText: string | null
  label: string
  colorToken?: string
}

/** 状态变更解析选项。 */
interface EventLogStateChangeOptions {
  /** 手动指定实体模式：用户显式选择的实体不受网络 / 功率噪声过滤限制。 */
  manual?: boolean
}

/** 解析实体状态变更文案 */
export function resolveEntityStateChangeMessage(
  entityId: string,
  oldState: StateSnapshot,
  newState: StateSnapshot,
  metadata?: Record<string, unknown> | null,
  options?: EventLogStateChangeOptions,
): EventLogStateChangeResolved | null {
  if (!newState) return null
  const newStateValue = newState.state == null ? '' : String(newState.state)
  const oldStateValue = oldState?.state == null ? undefined : String(oldState.state)
  const domain = eventLogWallDomainOf(entityId)
  // 自动模式排除路由器 / NAS 等网络数据量、速率与设备功率 / 电量类变更，避免高频遥测刷屏；手动指定时放行。
  if (!options?.manual) {
    if (isEventLogWallNetworkDataMetric(entityId, newState, metadata)) return null
    if (isEventLogWallPowerMetric(entityId, newState, metadata)) return null
  }

  if (oldState && oldStateValue === newStateValue) {
    const attrText = describeEventLogAttrChange(entityId, oldState.attributes, newState.attributes)
    if (!attrText) return null
    return { state: newStateValue, attrText, label: attrText }
  }

  if (!newStateValue) return null
  const normalizedState = newStateValue.trim().toLowerCase()
  if (domain === 'sensor') {
    return {
      state: newStateValue,
      attrText: null,
      label: formatEventLogSensorState(newStateValue, newState.attributes),
      colorToken: normalizedState === 'unavailable' ? 'alert' : normalizedState === 'unknown' ? 'muted' : 'attr',
    }
  }
  if (domain === 'binary_sensor') {
    return {
      state: newStateValue,
      attrText: null,
      label: resolveEventLogStateLabel(newStateValue, newState.attributes, domain),
      colorToken: resolveBinarySensorColorToken(newStateValue, newState.attributes),
    }
  }
  return {
    state: newStateValue,
    attrText: null,
    label: resolveEventLogStateLabel(newStateValue, newState.attributes, domain),
  }
}

/** 构建事件指纹（属性变更：entity|attr|text；状态变更：entity|state|old|new）。 */
export function buildEventLogFingerprint(
  entityId: string,
  oldState: StateSnapshot,
  newState: StateSnapshot,
  resolved: Pick<EventLogStateChangeResolved, 'state' | 'attrText'>,
): string {
  if (resolved.attrText) return `${entityId}|attr|${resolved.attrText}`
  const oldStateValue = oldState?.state == null ? '' : String(oldState.state)
  const newStateValue = resolved.state || (newState?.state == null ? '' : String(newState.state))
  return `${entityId}|state|${oldStateValue}|${newStateValue}`
}

/** 从实体元数据取出设备 id。 */
export function eventLogWallDeviceId(metadata: Record<string, unknown> | null | undefined): string {
  const deviceId = metadata?.deviceId ?? metadata?.device_id
  return typeof deviceId === 'string' ? deviceId.trim() : ''
}

/** 去重键入参：一条事件墙条目参与去重所需的字段。 */
interface EventLogWallDedupOptions {
  entityId: string
  label: string
  fingerprint: string | null
  deviceId?: string
}

/** 窗口期去重键：同一实体 / 同一设备在短时间内的相同标签只保留一条。灯实体常与同设备 switch 各推一次 state_changed，仅按 entityId 会显示成两行。不得按展示名去重 —— 不同设备的同名实体（多个「运行」「设备状态」）会被误杀。 */
export function eventLogWallDedupKeys(options: EventLogWallDedupOptions): string[] {
  const keys: string[] = []
  const label = String(options.label || '').trim()
  if (options.fingerprint) keys.push(options.fingerprint)
  if (options.entityId && label) keys.push(`entity:${options.entityId}|${label}`)
  const deviceId = String(options.deviceId || '').trim()
  if (deviceId && label) keys.push(`device:${deviceId}|${label}`)
  return keys
}

/** 状态颜色分类 token（渲染器映射为 CSS 类）。 */
function resolveStateColorToken(state: string, attrText: string | null): string {
  if (attrText) return 'attr'
  const normalizedState = String(state || '')
    .trim()
    .toLowerCase()
  if (normalizedState === 'on' || normalizedState === 'open') return 'on'
  if (normalizedState === 'off' || normalizedState === 'closed') return 'off'
  if (['unavailable', 'detected', 'wet', 'triggered', 'error', 'jammed', 'unsafe'].includes(normalizedState))
    return 'alert'
  if (['unknown', 'idle', 'standby', 'clear', 'dry', 'home', 'not_home'].includes(normalizedState)) return 'muted'
  if (['locked', 'cleaning', 'docked', 'returning', 'playing'].includes(normalizedState)) return 'on'
  if (['cool', 'heat', 'auto', 'dry', 'fan_only', 'heat_cool'].includes(normalizedState)) return 'climate'
  return 'muted'
}

/** 即时消息墙展示的单条事件。 */
interface EventLogWallEntry {
  id: string
  entityId: string
  name: string
  state: string
  timestamp: string
  colorToken: string
}

/** 格式化事件时间（HH:MM:SS）。 */
function formatEventLogTime(date: Date): string {
  const hours = String(date.getHours()).padStart(2, '0')
  const minutes = String(date.getMinutes()).padStart(2, '0')
  const seconds = String(date.getSeconds()).padStart(2, '0')
  return `${hours}:${minutes}:${seconds}`
}

/** 实体元数据：宿主传 `name` / `originalName` / `deviceId` / `platform` 等，值类型不定。 */
interface EventLogEntityMetadata {
  name?: unknown
  originalName?: unknown
  deviceId?: unknown
  device_id?: unknown
  platform?: unknown
}

/** 把未知入参收窄成元数据对象；非对象 → 空对象（调用方不必再判空）。 */
function toEventLogEntityMetadata(value: unknown): EventLogEntityMetadata {
  return value !== null && typeof value === 'object' ? (value as EventLogEntityMetadata) : {}
}

/** 取第一个非空字符串字段（元数据的同义字段名混用，按声明顺序兜底）。 */
function firstMetadataText(source: EventLogEntityMetadata, keys: readonly (keyof EventLogEntityMetadata)[]): string {
  for (const key of keys) {
    const raw = source[key]
    if (typeof raw === 'string' && raw.trim()) return raw.trim()
  }
  return ''
}

/** 解析实体显示名，依次回退：friendly_name → 元数据名 → 实体 id 主体。 */
export function eventLogWallEntityName(
  entityId: string,
  stateSnapshot: { attributes?: Record<string, unknown> } | null | undefined,
  metadata: Record<string, unknown> | null | undefined,
): string {
  const friendlyName = stateSnapshot?.attributes?.friendly_name
  const label =
    (typeof friendlyName === 'string' && friendlyName.trim()) ||
    firstMetadataText(toEventLogEntityMetadata(metadata), ['name', 'originalName']) ||
    entityId.split('.', 2)[1] ||
    entityId
  return String(label).replace(/_/g, ' ').trim()
}

/** 生成一条展示条目。 */
export function createEventLogEntry(
  entityId: string,
  resolved: EventLogStateChangeResolved,
  displayName: string,
  timestamp: Date = new Date(),
): EventLogWallEntry {
  return {
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    entityId,
    name: displayName,
    state: resolved.label,
    timestamp: formatEventLogTime(timestamp),
    colorToken: resolved.colorToken || resolveStateColorToken(resolved.state, resolved.attrText),
  }
}

/** 即时消息墙去重缓冲：负责窗口期去重、头插与条数截断。 */
export class EventLogWallBuffer {
  entries: EventLogWallEntry[] = []
  private maxEntries: number
  private recentKeys = new Map<string, number>()

  constructor(maxEntries = 20) {
    this.maxEntries = clampEntryLimit(maxEntries)
  }

  private mark(key: string): void {
    this.recentKeys.set(key, Date.now())
    if (this.recentKeys.size > EVENT_LOG_WALL_DEDUP_MAX_KEYS) {
      const now = Date.now()
      for (const [trackedKey, trackedAt] of this.recentKeys) {
        if (now - trackedAt > EVENT_LOG_WALL_DEDUP_MS) this.recentKeys.delete(trackedKey)
      }
    }
  }

  private seenRecently(key: string): boolean {
    const lastSeenAt = this.recentKeys.get(key)
    return lastSeenAt != null && Date.now() - lastSeenAt < EVENT_LOG_WALL_DEDUP_MS
  }

  setMaxEntries(maxEntries: number): void {
    this.maxEntries = clampEntryLimit(maxEntries)
    if (this.entries.length > this.maxEntries) this.entries.length = this.maxEntries
  }

  /** 尝试写入一条事件；被去重返回 false，写入成功返回 true。 */
  push(entry: EventLogWallEntry, dedupKeys: readonly string[]): boolean {
    const keys = [...new Set(dedupKeys.filter(Boolean))]
    for (const key of keys) {
      if (this.seenRecently(key)) return false
    }
    for (const key of keys) this.mark(key)
    this.entries.unshift(entry)
    if (this.entries.length > this.maxEntries) this.entries.length = this.maxEntries
    return true
  }

  clear(): void {
    this.entries.length = 0
    this.recentKeys.clear()
  }
}

function clampEntryLimit(maxEntries: number): number {
  const numericLimit = Math.round(Number(maxEntries))
  if (!Number.isFinite(numericLimit)) return 20
  return Math.max(1, Math.min(200, numericLimit))
}
