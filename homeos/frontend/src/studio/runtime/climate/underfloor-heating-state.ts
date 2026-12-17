/**
 * 地暖盘管的运行态显隐同步。
 *
 * 盘管节点由建筑层按 `floorRecord.underfloorHeating` 预生成（即使楼层开关关闭也会
 * 建好隐藏节点）。运行态按壁挂炉 / 热水器的 `floorHeating` 配置判断本层是否显示：
 * - `floorHeating` 缺省且主实体为 `climate.*`：跟随主实体实际制热（新默认）；
 * - `floorHeating: false`：关闭；
 * - `floorHeating: { entityId }`：从附加功能中选择来源，switch/binary_sensor/input_boolean
 *   状态为 `on`，sensor 状态等于 `active.trim()`，climate 需实际制热。
 * 旧楼层 `underfloorHeating` 开关（节点上的 `floorUnderfloorHeating`）仅在楼层内尚未配置
 * 新 `floorHeating` 时作为兼容兜底，新配置优先。
 */

type FloorHeatingRule = false | { entityId?: unknown; active?: unknown }

type FloorHeatingItem = {
  floorId?: unknown
  entityId?: unknown
  deviceId?: unknown
  underfloorHeating?: unknown
  floorHeating?: unknown
  extraControls?: ReadonlyArray<{ entityId?: unknown }>
}

type SceneNode = {
  visible?: boolean
  userData?: Record<string, unknown>
  traverse?: (callback: (child: SceneNode) => void) => void
}

type StateStore = Map<string, any> | Record<string, any> | null | undefined

/** 壁挂炉是否在制热（climate 实体；与上游 `heatingBoilerIsHeating` 严格同口径）。 */
export function heatingBoilerIsHeating(rawState: any): boolean {
  const snapshot = rawState?.newState || rawState
  const state = String(snapshot?.state || '')
    .trim()
    .toLowerCase()
  if (
    snapshot?.available === false ||
    !state ||
    ['off', 'unavailable', 'unknown', 'cool', 'dry', 'fan_only'].includes(state)
  )
    return false
  return (
    String(snapshot?.attributes?.hvac_action || '')
      .trim()
      .toLowerCase() === 'heating'
  )
}

/** 地暖动画跟随允许的实体域（与后端 `FLOOR_HEATING_ENTITY` 同口径）。 */
export function floorHeatingSourceAllowed(entityId: unknown): boolean {
  return (
    typeof entityId === 'string' && /^(switch|binary_sensor|input_boolean|sensor|climate)\.[a-z0-9_]+$/.test(entityId)
  )
}

/** 计算某条壁挂炉 / 热水器的地暖动画运行态。 */
export function floorHeatingState(
  item: FloorHeatingItem | null | undefined,
  states: StateStore,
  isAllowed: (stateEntry: any) => boolean = () => true,
): { available: boolean; running: boolean; state?: string } {
  if (!item || typeof item !== 'object') return { available: false, running: false }
  const rule = item.floorHeating as FloorHeatingRule | undefined
  const source =
    rule === undefined && typeof item.entityId === 'string' && item.entityId.startsWith('climate.')
      ? item.entityId
      : rule && typeof rule === 'object' && typeof rule.entityId === 'string'
        ? rule.entityId
        : ''
  if (
    !source ||
    !floorHeatingSourceAllowed(source) ||
    (rule && typeof rule === 'object' && !item.extraControls?.some((control) => control?.entityId === source))
  )
    return { available: false, running: false }
  const rawEntry = states instanceof Map ? states.get(source) : states?.[source]
  const snapshot = rawEntry?.newState || rawEntry
  const state = String(snapshot?.state ?? '').trim()
  if (
    !state ||
    rawEntry?.available === false ||
    snapshot?.available === false ||
    !isAllowed(rawEntry) ||
    ['unknown', 'unavailable'].includes(state.toLowerCase())
  )
    return { available: false, running: false }
  const running = source.startsWith('climate.')
    ? heatingBoilerIsHeating(snapshot)
    : source.startsWith('sensor.')
      ? state === (typeof rule === 'object' && typeof rule.active === 'string' ? rule.active.trim() : '')
      : state === 'on'
  return { available: true, running, state }
}

function itemMainEntityId(item: FloorHeatingItem): string {
  if (typeof item.entityId === 'string' && item.entityId) return item.entityId
  const deviceId = String(item.deviceId || '')
  return deviceId.startsWith('climate.') ? deviceId : ''
}

/** 旧版壁挂炉主实体制热判据（兼容无新 `floorHeating` 配置的存量楼层）。 */
function legacyMainEntityIsHeating(rawState: any): boolean {
  const snapshot = rawState?.newState || rawState
  if (!snapshot || typeof snapshot !== 'object') return false
  const attributes = snapshot.attributes && typeof snapshot.attributes === 'object' ? snapshot.attributes : {}
  const action = String(attributes.hvac_action ?? snapshot.hvacAction ?? snapshot.action ?? '').toLowerCase()
  if (action) return action === 'heating' || action === 'heat'
  const mode = String(attributes.hvac_mode ?? snapshot.hvacMode ?? snapshot.mode ?? snapshot.state ?? '').toLowerCase()
  return mode === 'heat' || mode === 'heating'
}

function readStateEntry(states: StateStore, entityId: string): any {
  return states instanceof Map ? states.get(entityId) : states?.[entityId]
}

export function syncUnderfloorHeatingVisibility(options: {
  root: SceneNode | null | undefined
  environment?: {
    heatingBoilers?: ReadonlyArray<FloorHeatingItem>
    waterHeaters?: ReadonlyArray<FloorHeatingItem>
  } | null
  states?: StateStore
}): void {
  const root = options.root
  if (!root || typeof root.traverse !== 'function') return
  const devices = [...(options.environment?.heatingBoilers || []), ...(options.environment?.waterHeaters || [])].filter(
    (item): item is FloorHeatingItem => Boolean(item) && typeof item === 'object',
  )
  const floorItems = new Map<string, FloorHeatingItem[]>()
  for (const item of devices) {
    const floorId = String(item.floorId || '')
    if (!floorId) continue
    const list = floorItems.get(floorId)
    if (list) list.push(item)
    else floorItems.set(floorId, [item])
  }
  const floorHasExplicitRule = new Set<string>()
  for (const [floorId, items] of floorItems)
    if (items.some((item) => item.floorHeating !== undefined)) floorHasExplicitRule.add(floorId)
  const legacyFloorSwitchByFloor = new Map<string, boolean>()
  root.traverse((node) => {
    const floorId = node?.userData?.floorId
    if (floorId === undefined || floorId === null || floorId === '') return
    if (typeof node.userData?.floorUnderfloorHeating === 'boolean')
      legacyFloorSwitchByFloor.set(String(floorId), node.userData.floorUnderfloorHeating)
  })
  const heatingFloorIds = new Set<string>()
  for (const [floorId, items] of floorItems) {
    const hasExplicitRule = floorHasExplicitRule.has(floorId)
    const legacyFloorAllowed = legacyFloorSwitchByFloor.get(floorId) !== false
    for (const item of items) {
      const hasNewSource =
        item.floorHeating !== undefined || (typeof item.entityId === 'string' && item.entityId.startsWith('climate.'))
      if (hasNewSource) {
        if (floorHeatingState(item, options.states).running) {
          heatingFloorIds.add(floorId)
          break
        }
        continue
      }
      // 新配置优先：本层已有显式 floorHeating 时不再使用旧楼层开关兜底。
      if (hasExplicitRule || !legacyFloorAllowed) continue
      if (item.underfloorHeating === false) continue
      const mainEntityId = itemMainEntityId(item)
      if (!mainEntityId) continue
      if (legacyMainEntityIsHeating(readStateEntry(options.states, mainEntityId))) {
        heatingFloorIds.add(floorId)
        break
      }
    }
  }
  root.traverse((node) => {
    const floorId = node?.userData?.floorId
    if (floorId === undefined || floorId === null || floorId === '') return
    const shouldShow = heatingFloorIds.has(String(floorId))
    node.traverse?.((child) => {
      if (child?.userData?.underfloorHeating === true) child.visible = shouldShow
    })
  })
}
