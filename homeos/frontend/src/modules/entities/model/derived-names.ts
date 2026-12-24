import type { DerivedEntityProjection, HaEntityState, HaEntityView } from './entity'

/**
 * 将完整 HA 实体裁剪为派生索引实际消费的紧凑投影。
 * 派生计算只读 state / last_changed 与 attributes 中的 friendly_name / battery_level / battery，
 * 过滤掉其余大属性对象后再送进 Worker，避免每次状态推送重复克隆整份 attributes。
 */
export function projectDerivedEntity(
  entity: HaEntityState | DerivedEntityProjection | null | undefined,
): DerivedEntityProjection | null {
  if (!entity) return null
  const sourceAttributes = entity.attributes
  let projectedAttributes: Record<string, unknown> | undefined
  if (sourceAttributes) {
    const friendlyName = sourceAttributes.friendly_name,
      batteryLevel = sourceAttributes.battery_level,
      battery = sourceAttributes.battery
    if (friendlyName !== undefined || batteryLevel !== undefined || battery !== undefined) {
      projectedAttributes = {}
      if (friendlyName !== undefined) projectedAttributes.friendly_name = friendlyName
      if (batteryLevel !== undefined) projectedAttributes.battery_level = batteryLevel
      if (battery !== undefined) projectedAttributes.battery = battery
    }
  }
  return projectedAttributes
    ? { state: entity.state, last_changed: entity.last_changed, attributes: projectedAttributes }
    : { state: entity.state, last_changed: entity.last_changed }
}

/**
 * 判断实体是否配置了 HA friendly_name 属性。
 *
 * @param entity 实体状态。
 * @returns 存在 friendly_name 返回 true，否则返回 false。
 */
export function hasEntityFriendlyName(entity: HaEntityView | null | undefined): boolean {
  // check-restricted-syntax-ignore: 规范实现本身
  return Boolean(entity?.attributes?.friendly_name)
}

/**
 * 折叠「整段重复」的展示名（如 HA friendly_name 写成「HUAWEI Mate X5 HUAWEI Mate X5」）。
 * 仅处理对半完全相同的情况，避免误伤正常长短语。
 */
function collapseRepeatedDisplayName(name: string): string {
  const trimmedName = String(name || '')
    .trim()
    .replace(/\s+/g, ' ')
  if (!trimmedName) return ''
  const parts = trimmedName.split(' ')
  if (parts.length < 2 || parts.length % 2 !== 0) return trimmedName
  const half = parts.length / 2
  const firstHalf = parts.slice(0, half).join(' ')
  const secondHalf = parts.slice(half).join(' ')
  return firstHalf && firstHalf === secondHalf ? firstHalf : trimmedName
}

/**
 * 获取实体展示名：优先 friendly_name，否则取 entity_id 的后缀（domain 之后部分）。
 *
 * @param entityId 实体 ID。
 * @param entity 实体状态。
 * @returns 展示名；entityId 为空时返回空字符串。
 */
export function getEntityDisplayName(entityId: string, entity: HaEntityView | null | undefined): string {
  if (!entityId) return ''
  // check-restricted-syntax-ignore: 规范实现本身
  const raw = entity?.attributes?.friendly_name || entityId.split('.')[1] || entityId
  return collapseRepeatedDisplayName(String(raw))
}
