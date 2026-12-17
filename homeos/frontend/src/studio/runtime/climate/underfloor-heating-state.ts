/**
 * 地暖盘管的运行态显隐同步。
 *
 * 盘管节点由建筑层按 `floorRecord.underfloorHeating` 预生成（即使楼层开关关闭也会
 * 建好隐藏节点），运行态只看**本层取暖壁挂炉是否处于制热状态**且其
 * `underfloorHeating !== false`：满足则显示该层盘管，关闭 / 非制热 / 未绑定时隐藏。
 */

type BoilerHeatingRecord = {
  floorId?: unknown
  entityId?: unknown
  deviceId?: unknown
  underfloorHeating?: unknown
}

type SceneNode = {
  visible?: boolean
  userData?: Record<string, unknown>
  traverse?: (callback: (child: SceneNode) => void) => void
}

function boilerEntityIdOf(boiler: BoilerHeatingRecord): string {
  if (typeof boiler.entityId === 'string' && boiler.entityId) return boiler.entityId
  const deviceId = String(boiler.deviceId || '')
  return deviceId.startsWith('climate.') ? deviceId : ''
}

/** 壁挂炉是否在制热（与 climate.ts 的判据同口径，但直接读 HA 原始状态）。 */
function boilerEntityIsHeating(rawState: any): boolean {
  const snapshot = rawState?.newState || rawState
  if (!snapshot || typeof snapshot !== 'object') return false
  const attributes = snapshot.attributes && typeof snapshot.attributes === 'object' ? snapshot.attributes : {}
  const action = String(attributes.hvac_action ?? snapshot.hvacAction ?? snapshot.action ?? '').toLowerCase()
  if (action) return action === 'heating' || action === 'heat'
  const mode = String(attributes.hvac_mode ?? snapshot.hvacMode ?? snapshot.mode ?? snapshot.state ?? '').toLowerCase()
  return mode === 'heat' || mode === 'heating'
}

export function syncUnderfloorHeatingVisibility(options: {
  root: SceneNode | null | undefined
  environment?: { heatingBoilers?: ReadonlyArray<BoilerHeatingRecord> } | null
  states?: Record<string, any> | null
}): void {
  const root = options.root
  if (!root || typeof root.traverse !== 'function') return
  const heatingFloorIds = new Set<string>()
  for (const boiler of options.environment?.heatingBoilers || []) {
    if (!boiler || typeof boiler !== 'object') continue
    if (boiler.underfloorHeating === false) continue
    const floorId = String(boiler.floorId || '')
    const entityId = boilerEntityIdOf(boiler)
    if (!floorId || !entityId) continue
    if (boilerEntityIsHeating(options.states?.[entityId])) heatingFloorIds.add(floorId)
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
