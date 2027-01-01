/** 定义各域（climate / light / fan 等）"控制 / 设定类"属性白名单。 */
import { getEntityDomain } from '@homeos/shared/entity'
import type { EntitySnapshot } from '@/modules/entities/model/entity'
import { formatEntityAttrValueText } from '@/modules/entities/model/attr-format'

type EntityAttributes = NonNullable<EntitySnapshot['attributes']>

/**
 * 各域「控制/设定类」属性白名单：state 未变但这些属性变化时也应记录为一条事件
 * （与后端 event-log-tier-util.ts ATTR_CHANGE_TRIGGERS 保持一致）。
 * 导出给 studio 即时消息墙派生「有白名单的域」清单用 —— 域名单只有这一份，不再各抄一张。
 */
export const ATTR_CHANGE_TRIGGERS: Record<string, readonly string[]> = {
  climate: [
    'temperature',
    'target_temp_high',
    'target_temp_low',
    'humidity',
    'fan_mode',
    'preset_mode',
    'swing_mode',
    'hvac_mode',
  ],
  light: ['brightness', 'color_temp', 'color_temp_kelvin', 'rgb_color', 'hs_color', 'effect'],
  fan: ['percentage', 'preset_mode', 'oscillating', 'direction'],
  cover: ['current_position', 'current_tilt_position'],
  media_player: ['volume_level', 'source'],
  water_heater: ['temperature', 'operation_mode'],
  vacuum: ['fan_speed'],
}

/** ATTR_CHANGE_LABELS：对象常量，字段 / 方法语义见定义处。 */
export const ATTR_CHANGE_LABELS: Record<string, string> = {
  temperature: '目标温度',
  target_temp_high: '温度上限',
  target_temp_low: '温度下限',
  humidity: '目标湿度',
  fan_mode: '风速',
  preset_mode: '模式',
  swing_mode: '摆风',
  hvac_mode: '运行模式',
  brightness: '亮度',
  color_temp: '色温',
  color_temp_kelvin: '色温',
  rgb_color: '颜色',
  hs_color: '颜色',
  effect: '灯效',
  percentage: '风速',
  oscillating: '摆头',
  direction: '风向',
  current_position: '位置',
  current_tilt_position: '角度',
  volume_level: '音量',
  source: '输入源',
  operation_mode: '模式',
  fan_speed: '吸力',
}

/**
 * 将属性原始值格式化为用户可读文案（与属性面板共用 formatEntityAttrValue）。
 */
function formatAttrValue(key: string, rawValue: unknown): string {
  return formatEntityAttrValueText(key, rawValue)
}

/** 属性白名单值快速比较：原始值用 Object.is，复合值才走 JSON 序列化（避免每次推送对全部触发键 stringify）。 */
function triggerAttrEquals(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true
  if (a == null || b == null) return false
  if (typeof a !== 'object' || typeof b !== 'object') return false
  return JSON.stringify(a) === JSON.stringify(b)
}

/**
 * 比较新旧属性，返回首个变化的控制属性描述（如"风速 自动 → 高"）。
 *
 * 仅检查当前实体域的 ATTR_CHANGE_TRIGGERS 白名单属性，
 * 使用 JSON 序列化做深比较，返回首个变化属性的描述。
 *
 * `formatValue` 可注入：主应用用默认的 `formatEntityAttrValueText`（带实体上下文的完整口径），
 * studio 即时消息墙注入自己的紧凑口径（`/255`、`%`、`°C` 等不带上文即可读）。
 * 注入点存在的原因是「属性白名单 + 首处变更 + 文案拼接」这段控制流此前被整段抄进了 studio，
 * 两份表与两份循环任意一边改动就会分叉 —— 现在只留一处。
 *
 * @param entityId 实体 ID。
 * @param oldAttrs 旧属性对象。
 * @param newAttrs 新属性对象。
 * @param formatValue 属性值 → 文案（可选）。
 * @returns 属性变更描述；无变化或域无白名单时返回 null。
 */
export function describeAttrChange(
  entityId: string,
  oldAttrs: EntityAttributes | undefined,
  newAttrs: EntityAttributes | undefined,
  formatValue: (key: string, value: unknown, attrs?: EntityAttributes) => string = formatAttrValue,
): string | null {
  const domain = getEntityDomain(entityId)
  const triggers = ATTR_CHANGE_TRIGGERS[domain]
  if (!triggers || !oldAttrs || !newAttrs) return null
  for (const key of triggers) {
    if (!triggerAttrEquals(oldAttrs[key], newAttrs[key])) {
      const label = ATTR_CHANGE_LABELS[key] || key
      return `${label} ${formatValue(key, oldAttrs[key], newAttrs)} → ${formatValue(key, newAttrs[key], newAttrs)}`
    }
  }
  return null
}

/**
 * 解析 EventLog stateDiff 中的属性变更字符串。
 *
 * 格式：`attr:{key}:{oldRaw}→{newRaw}`，如 `attr:fan_mode:auto→high`。
 * 解析后返回与 describeAttrChange 一致的描述文案。
 *
 * @param stateDiff stateDiff 字符串。
 * @returns 属性变更描述；格式不匹配时返回 null。
 */
export function parseAttrStateDiff(stateDiff: string): string | null {
  if (!stateDiff || !stateDiff.startsWith('attr:')) return null
  const body = stateDiff.slice(5)
  const sep = body.indexOf(':')
  if (sep < 0) return null
  const key = body.slice(0, sep)
  const rest = body.slice(sep + 1)
  const arrow = rest.indexOf('→')
  if (arrow < 0) return null
  const oldRaw = rest.slice(0, arrow)
  const newRaw = rest.slice(arrow + 1)
  const label = ATTR_CHANGE_LABELS[key] || key
  return `${label} ${formatAttrValue(key, oldRaw)} → ${formatAttrValue(key, newRaw)}`
}
