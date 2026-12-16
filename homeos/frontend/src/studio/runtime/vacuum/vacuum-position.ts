/**
 * 石头（Roborock）位置轮询（上游 `vacuum-position.js`）。
 *
 * ## 为什么需要它
 *
 * 多数 HA 集成只在清扫时把 `vacuum_position` 写进属性；石头机型常常**不写**属性，
 * 只提供诊断服务。后端 `GET /api/v1/ha/vacuum/position` 会做有界共享读取（每实体 8 s），
 * 前端按 10 s 轮询即可，多开几块墙屏也不会把 HA 打满。
 *
 * ## 只对「真的需要」的绑定轮询
 *
 * 三个条件同时满足才轮询：
 * 1. `vacuumPlatform === 'roborock'` 且 `roborockPolling === true`（用户在面板里开的）；
 * 2. 地图能力不是标准三点标定（有标定就用属性，不必多打一次后端）；
 * 3. 机器正在清扫或回充（待机时位置不会变，轮询纯浪费）。
 *
 * 另外「同一实体挂在多个楼层」时不轮询：落点会分不清该算哪层。
 */

const ROBOROCK_POSITION_INTERVAL = 10_000
/** 单次请求超时（略大于后端的 8 s 共享窗口）。 */
const REQUEST_TIMEOUT = 11_000

interface VacuumPositionTarget {
  id: string
  entityId: string
  floorId?: string
  vacuumPlatform?: string
  roborockPolling?: boolean
  motionEnabled?: boolean
  visible?: boolean
  map?: { entityId?: string; sourceMapId?: string }
}

interface VacuumPositionResult {
  x: number
  y: number
  heading?: number | null
}

type PositionFetcher = (item: VacuumPositionTarget, signal: AbortSignal) => Promise<VacuumPositionResult | null>

/** 同一实体是否被多个可见楼层同时使用（此时落点楼层不可判定）。 */
export function roborockFloorAmbiguous(item: VacuumPositionTarget, bindings: readonly VacuumPositionTarget[]): boolean {
  return bindings.some(
    (other) =>
      other.entityId === item.entityId &&
      other.floorId !== item.floorId &&
      other.visible !== false &&
      other.motionEnabled !== false &&
      other.roborockPolling === true,
  )
}

/**
 * 逐个绑定判定是否轮询。
 *
 * `mapCapability` 由调用方提供（`standard` = 三点标定可用；`ecovacs` = 厂商自带坐标系），
 * 有其中任何一个就不需要走石头诊断服务。
 */
export function roborockPositionTargets(
  bindings: readonly VacuumPositionTarget[],
  bindingsByEntityId: Record<string, any>,
  activeItemIds: ReadonlySet<string>,
  mapCapability: (
    item: VacuumPositionTarget,
    mapState: any,
  ) => { standard: boolean; ecovacs: boolean; moving: boolean },
): VacuumPositionTarget[] {
  return bindings.filter((item) => {
    if (!activeItemIds.has(item.id)) return false
    if (item.vacuumPlatform !== 'roborock' || item.roborockPolling !== true) return false
    if (item.motionEnabled === false || item.visible === false) return false
    if (roborockFloorAmbiguous(item, bindings)) return false
    const stateEntry = bindingsByEntityId[item.entityId]
    const state = stateEntry?.newState || stateEntry
    const mapState = bindingsByEntityId[item.map?.entityId || '']
    const capability = mapCapability(item, mapState?.newState || mapState)
    // 有标定或厂商坐标系时，属性里的位置就够用。
    if (capability.standard || capability.ecovacs) return false
    return capability.moving === true && ['cleaning', 'returning'].includes(String(state?.state || ''))
  })
}

/** 默认取数：走后端共享读取接口。 */
async function defaultFetchPosition(
  item: VacuumPositionTarget,
  signal: AbortSignal,
): Promise<VacuumPositionResult | null> {
  const response = await fetch(`/api/v1/ha/vacuum/position?entityId=${encodeURIComponent(item.entityId)}`, {
    credentials: 'same-origin',
    cache: 'no-store',
    signal,
  })
  if (!response.ok) return null
  const payload = await response.json().catch(() => null)
  if (!payload?.available) return null
  const x = Number(payload.x)
  const y = Number(payload.y)
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null
  const heading = Number(payload.heading)
  return { x, y, heading: Number.isFinite(heading) ? heading : null }
}

interface RoborockPositionPoller {
  /** 同步轮询集合：新目标开始轮询，消失的目标停止。 */
  sync(scope: string, targets: readonly VacuumPositionTarget[]): void
  dispose(): void
}

/**
 * 创建轮询器。
 *
 * 每个目标独立计时（`10 s` 间隔 − 本次耗时，最小 0），互不等待；`AbortController`
 * 在下一轮开始前与新结果到达之后都不复用，避免「上一轮的迟到响应覆盖新位置」。
 */
export function createRoborockPositionPoller(
  onPosition: (item: VacuumPositionTarget, result: VacuumPositionResult) => void,
  fetchPosition: PositionFetcher = defaultFetchPosition,
  { intervalMs = ROBOROCK_POSITION_INTERVAL } = {},
): RoborockPositionPoller {
  interface Entry {
    key: string
    item: VacuumPositionTarget
    scope: string
    timer: any
    controller: AbortController | null
    stopped: boolean
  }
  const entries = new Map<string, Entry>()
  let isDisposed = false

  function stopEntry(entry: Entry): void {
    entry.stopped = true
    entries.delete(entry.key)
    clearTimeout(entry.timer)
    entry.controller?.abort()
    entry.controller = null
  }

  async function tick(entry: Entry): Promise<void> {
    if (entry.stopped || isDisposed || entries.get(entry.key) !== entry) return
    const controller = new AbortController()
    entry.controller = controller
    const timeoutId = setTimeout(() => controller.abort(), REQUEST_TIMEOUT)
    const startedAt = performance.now()
    try {
      const result = await fetchPosition(entry.item, controller.signal)
      // 迟到响应：这一轮已经不是「当前」的就丢弃。
      if (entries.get(entry.key) === entry && !controller.signal.aborted && result) {
        onPosition(entry.item, result)
      }
    } catch {
      // 网络/超时：下一轮再试，不改变轮询节奏。
    } finally {
      clearTimeout(timeoutId)
      entry.controller = null
      if (entries.get(entry.key) === entry && !isDisposed) {
        const elapsed = performance.now() - startedAt
        entry.timer = setTimeout(() => void tick(entry), Math.max(0, intervalMs - elapsed))
      }
    }
  }

  return {
    sync(scope, targets) {
      if (isDisposed) return
      const nextKeys = new Set(targets.map((target) => target.id))
      for (const entry of [...entries.values()]) {
        if (entry.scope !== scope || !nextKeys.has(entry.key)) stopEntry(entry)
      }
      for (const target of targets) {
        if (entries.has(target.id)) continue
        const entry: Entry = { key: target.id, item: target, scope, timer: null, controller: null, stopped: false }
        entries.set(entry.key, entry)
        void tick(entry)
      }
    },
    dispose() {
      isDisposed = true
      for (const entry of [...entries.values()]) stopEntry(entry)
    },
  }
}

export { REQUEST_TIMEOUT as ROBOROCK_POSITION_TIMEOUT }
