/** 灯光同层组合（上游 `light-combinations.js` 移植）：成员上限、不兼容灯判定、组合/解散与组合 UI 辅助。 */

import type { LightCombinationConfig, LightCombinationEntry } from './interaction3d-contracts'

/** 单个灯光组合最多容纳的灯数（与后端校验一致）。 */
export const MAX_COMBINATION_LIGHTS = 6

export interface LightEntryLike {
  id: string
  floorId?: string
  entityId?: string
  label?: string
  icon?: string
  x?: number
  y?: number
  height?: number
  followFloor?: boolean
  size?: number
  iconSize?: number
  hitSize?: number
  clickAction?: string
  [key: string]: unknown
}

/** 支持颜色但不支持色温的可用彩灯不能加入组合（整组调色温时行为不一致）。 */
export function incompatibleLight(light: any): boolean {
  return !!(light?.available && light.colorModes?.length && light.colorSupported && !light.temperatureSupported)
}

/** 校验后的组合：成员同层、互不重复、不超过上限且只归属一个组合；不满足条件的组合自动解散并保留单灯。 */
export function lightEntries<Item extends LightEntryLike>(
  { lights = [], lightCombinations = [] }: { lights?: Item[]; lightCombinations?: LightCombinationConfig[] },
  isIncompatible?: (light: Item) => unknown,
): Array<Item | LightCombinationEntry<Item>> {
  if (!lightCombinations.length) return lights
  const byId = new Map(lights.map((light) => [light.id, light]))
  const claimedMemberIds = new Set<string>()
  const result = new Map<string, LightCombinationEntry<Item>>()
  for (const combination of lightCombinations) {
    const memberIds = combination?.memberIds
    if (
      !combination?.id ||
      byId.has(combination.id) ||
      result.has(combination.id) ||
      !Array.isArray(memberIds) ||
      memberIds.length < 2 ||
      memberIds.length > MAX_COMBINATION_LIGHTS ||
      new Set(memberIds).size !== memberIds.length ||
      memberIds.some(
        (memberId) =>
          claimedMemberIds.has(memberId) ||
          !byId.has(memberId) ||
          byId.get(memberId)!.floorId !== combination.floorId ||
          isIncompatible?.(byId.get(memberId)!),
      )
    )
      continue
    memberIds.forEach((memberId) => claimedMemberIds.add(memberId))
    result.set(combination.id, {
      ...combination,
      isLightCombination: true,
      memberItems: memberIds.map((memberId) => byId.get(memberId)!),
    })
  }
  return [...result.values(), ...lights.filter((light) => !claimedMemberIds.has(light.id))]
}

/** 灯光组合 id 前缀 + 唯一后缀。 */
export function lightCombinationId(suffix: string): string {
  return `light-combo:${suffix}`
}

/** 以第一盏灯的位置/外观为台账，创建同层灯光组合配置。 */
export function createLightCombination(
  light: LightEntryLike,
  otherMemberIds: string[],
  idSuffix: string,
): LightCombinationConfig {
  const { floorId, x, y, height, followFloor, size = 44, iconSize = 26 } = light
  return {
    id: lightCombinationId(idSuffix),
    label: '灯光组合',
    adjustTurnsOn: false,
    floorId,
    memberIds: [light.id, ...otherMemberIds],
    x,
    y,
    height,
    ...(followFloor ? { followFloor: true } : {}),
    size,
    iconSize,
    hitSize: light.hitSize ?? Math.max(44, size),
    icon: light.icon || 'mdi:lightbulb',
    clickAction: 'focus',
  } as LightCombinationConfig
}

/** 解散时移除某成员（或直接解散）；成员剩余 >=2 则保留组合，否则删除整个组合并返回首个剩余灯 id。 */
export function ungroupLight(
  properties: { lightCombinations?: LightCombinationConfig[] },
  combination: LightCombinationConfig,
  removedLightId?: string,
): string {
  const remaining = combination.memberIds.filter((memberId) => memberId !== removedLightId)
  if (removedLightId && remaining.length >= 2) {
    combination.memberIds = remaining
    return combination.id
  }
  properties.lightCombinations = (properties.lightCombinations || []).filter((candidate) => candidate !== combination)
  if (!properties.lightCombinations.length) delete properties.lightCombinations
  return remaining[0] || ''
}
