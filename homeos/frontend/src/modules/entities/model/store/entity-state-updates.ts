import type { Socket } from 'socket.io-client'
import { getActivePinia } from 'pinia'
import { useLayoutStore } from '@/modules/dashboard/model/layout/layout.store.ts'
import {
  getActiveSubscribeDomains,
  collectWsPinnedEntityIds,
  getActiveSubscriptionScope,
} from '@/modules/entities/model/ws-subscription'
import { resolveActivePopupEntityId } from '@/modules/entities/model/store/active-popup-entity'
import { getEntityDomain } from '@homeos/shared/entity'
import type { Ref } from 'vue'
import { optimisticExpectationSatisfied } from '@/modules/entities/model/store/optimistic-expectation'
import type { OptimisticEntry } from '@/modules/entities/model/store/optimistic'
import type {
  EntitiesMap,
  EntityPatch,
  EntityStateListenerFlushDeps,
  EntityStateListenerLogger,
  EntityStateListenerPayload,
  EntityStateNotifyArgs,
  HaEntityState,
  OptimisticPrediction,
  ResolveListenerOldStateArgs,
} from '@/modules/entities/model/entity'
import {
  isStaleState,
  mergeWsStateChange,
  normalizeWsBatchChange,
  type WsDeltaChange,
  dispatchStateListener,
  enqueueStateListenerNotifications,
  notifyStateListener,
  stateListenerPayloadFingerprint,
} from '@/modules/entities/model/state'
import { EVENT_LOG_OVERLAY_DOMAINS } from '@/modules/entities/model/event-log-domains'

/** 构建前端 Socket.IO 连接参数 */

export function buildEntitySocketUrl(): string | undefined {
  const direct = import.meta.env.VITE_BACKEND_URL?.trim()
  if (direct) return direct
  // 开发环境默认走 Vite 同源代理（/socket.io → 127.0.0.1:8801），避免直连 localhost:8801 在 Windows/IPv6 下失败
  return undefined
}

/**
 * 构建握手 auth：since/lastEventId 增量游标 + 订阅域 + pinned 实体 ID
 *
 * @param lastSocketEventAt - 上次收到事件的时间戳；缺失时回退当前时间减 60s。
 * @param lastEventId - 上次收到的事件序号；缺失时回退 0。
 * @param hasBaseline - 本地是否已有完整基线（发生过一次成功同步）。
 *   服务端据此决定「只发增量回放」还是「必须发全量快照」：首次打开页面时为 false，
 *   否则服务端会以为我们已经持有全部实体，只补 60s 的增量。
 * @returns Socket.IO auth 对象；Pinia 未就绪时跳过 pinned（后续 update_subscription 补发）。
 */
export function buildEntitySocketAuth(
  lastSocketEventAt: number | null | undefined,
  lastEventId: number | null | undefined,
  hasBaseline = false,
): Record<string, unknown> {
  const auth: Record<string, unknown> = {
    since: lastSocketEventAt || Date.now() - 60_000,
    lastEventId: lastEventId || 0,
    hasBaseline: Boolean(hasBaseline),
  }
  const domains = getActiveSubscribeDomains()
  if (domains?.length) {
    auth.subscribeDomains = domains
  }
  // 按区域 / 设备订阅：未声明时**不带**这两个键，服务端按「不收窄」处理。
  const scope = getActiveSubscriptionScope()
  if (scope) {
    if (scope.areaIds.length) auth.areaIds = scope.areaIds
    if (scope.deviceIds.length) auth.deviceIds = scope.deviceIds
  }
  try {
    const pinia = getActivePinia()
    if (pinia) {
      const layout = useLayoutStore(pinia)
      const pinned = collectWsPinnedEntityIds(layout.layoutConfig, resolveActivePopupEntityId())
      if (pinned.length) auth.pinnedEntityIds = pinned
    }
  } catch {
    /* Pinia 未就绪时跳过 pinned，后续 update_subscription 补发 */
  }
  return auth
}

/** 重连前刷新握手游标，使服务端 state_replay 更精确 */
export function refreshEntitySocketAuth(
  socket: Socket | null | undefined,
  lastSocketEventAt: number | null | undefined,
  lastEventId: number | null | undefined,
): void {
  if (!socket) return
  // 能走到重连说明此前至少同步过一次；时间为 0（从未收到事件）时仍按「无基线」处理。
  const hasBaseline = Boolean(lastSocketEventAt && lastSocketEventAt > 0)
  socket.auth = buildEntitySocketAuth(lastSocketEventAt, lastEventId, hasBaseline)
}

/** 构建 Socket.IO 连接 options：withCredentials + msgpack + polling 优先 + 无限重连。
 * parser 由传输层按需动态加载后传入（B21：socket.io 不进首屏静态依赖）。 */
export function buildEntitySocketOptions(auth: Record<string, unknown>, parser: unknown) {
  return {
    withCredentials: true,
    auth,
    parser,
    // polling 优先：先经 HTTP 握手（后端不可达时 Vite 代理回 503 → 安静的 connect_error），
    // 会话建立后再升级到 WebSocket。若 websocket 优先，后端重启/未就绪时每次重连都会
    // 触发浏览器级「WebSocket is closed before the connection is established」报错。
    transports: ['polling', 'websocket'] as ('polling' | 'websocket')[],
    reconnection: true,
    reconnectionAttempts: Infinity,
    reconnectionDelay: 1000,
    reconnectionDelayMax: 30000,
    randomizationFactor: 0.3,
  }
}

/** 实体状态更新核心逻辑 */

const IMMEDIATE_DOMAINS = new Set<string>(EVENT_LOG_OVERLAY_DOMAINS)

export interface EntityStateUpdateDeps {
  entities: EntitiesMap
  totalCount: Ref<number>
  entityVisible: (entityId: string) => boolean
  optimisticState: Map<string, OptimisticEntry>
  clearOptimistic: (entityId: string) => void
  scheduleRebuildDerived: () => void
  patchDerivedChanges?: (patches: EntityPatch[]) => void
  patchProjectionsFromChanges?: (changes: Array<{ entity_id: string }>) => void
  entitiesCacheHydrated: Ref<boolean>
  schedulePersistEntityCache: () => void
  markEntityCacheDirty?: (entityId: string) => void
  bumpEntityStateRevision?: (entityId?: string) => void
  /** 批量递增版本号：一次性 bump 全局 + 按实体/按域去重，避免逐实体 3 次响应式写 */
  bumpEntityStateRevisionBatch?: (entityIds: string[]) => void
  haStateChanged: (oldState: HaEntityState | null | undefined, newState: HaEntityState | null | undefined) => boolean
  shouldNotifyStateChange: (args: EntityStateNotifyArgs) => boolean
  resolveListenerOldState: (args: ResolveListenerOldStateArgs) => HaEntityState | null
  logger?: EntityStateListenerLogger
}

function isImmediateListenerEntity(entityId: string): boolean {
  return IMMEDIATE_DOMAINS.has(getEntityDomain(entityId))
}

function getListenerDeps(deps: EntityStateUpdateDeps): EntityStateListenerFlushDeps {
  return { logger: deps.logger ?? { error: () => undefined } }
}

/** WS 合并后移除乐观标记，避免实体长期携带 _optimistic 并阻断监听器派发 */
function finalizeMergedEntity(mergedNew: HaEntityState | null | undefined): HaEntityState | null {
  if (!mergedNew?._optimistic) return mergedNew ?? null
  const next: HaEntityState = { ...mergedNew }
  delete next._optimistic
  return next
}

/** 复合值浅比较已下沉到 @homeos/shared/attr-value-equals（前后端共享真相源，避免漂移）。 */

/**
 * 判断服务端推送是否与乐观预测一致（实现下沉到 optimisticExpectationSatisfied，
 * 与短路共用真相源避免漂移）。
 */
function optimisticPushMatches(
  entry: OptimisticEntry | undefined,
  mergedNew: HaEntityState | null | undefined,
): boolean {
  return optimisticExpectationSatisfied(entry?.expected, mergedNew)
}

function mergeUnconfirmedOptimistic(
  cached: HaEntityState | null,
  pushed: HaEntityState | null,
  expected: OptimisticPrediction | undefined,
): HaEntityState | null {
  const base = cached || pushed
  if (!base) return pushed
  const next: HaEntityState = { ...base }
  if (pushed) {
    // 逐字段显式覆盖：HaEntityState 无索引签名，不能用 Record 强转
    next.entity_id = pushed.entity_id || next.entity_id
    next.state = pushed.state
    if (pushed.last_changed !== undefined) next.last_changed = pushed.last_changed
    if (pushed.last_updated !== undefined) next.last_updated = pushed.last_updated
  }
  const attrs: Record<string, unknown> = {
    ...((base.attributes as Record<string, unknown>) || {}),
    ...((pushed?.attributes as Record<string, unknown>) || {}),
  }
  const expectedAttrs = expected?.attributes
  if (expectedAttrs) {
    for (const key of Object.keys(expectedAttrs)) {
      const value = expectedAttrs[key]
      // 预测为「删除该属性」时同样保持删除，避免被推送值复活
      if (value === undefined) delete attrs[key]
      else attrs[key] = value
    }
  }
  next.attributes = attrs
  if (expected?.state !== undefined) next.state = expected.state
  next._optimistic = true
  return next
}

/** per-entity 应用核心：规范化 → 乐观匹配 → 合并 → 写缓存 → 通知 → totalCount → derived patch；
 * 单条与批量共用以收敛约 90% 重复逻辑，派发/聚合策略由两路径各自保留。 */
interface EntityChangeOutcome {
  entityId: string
  mergedNew: HaEntityState | null
  notifyPayload: EntityStateListenerPayload | null
  derivedPatch: EntityPatch | null
  countDelta: -1 | 0 | 1
}

/** 删除事件：清缓存 + 递减总数 + 派发「新态为空」的监听通知（看板/卡片据此决定渲染，必须派发）。 */
function removalOutcome(
  deps: EntityStateUpdateDeps,
  entityId: string,
  cached: HaEntityState | null,
): EntityChangeOutcome | null {
  if (deps.optimisticState.has(entityId)) deps.clearOptimistic(entityId)
  delete deps.entities[entityId]
  deps.markEntityCacheDirty?.(entityId)
  const notifyPayload: EntityStateListenerPayload | null = cached
    ? { entity_id: entityId, new_state: null, old_state: cached }
    : null
  return {
    entityId,
    mergedNew: null,
    notifyPayload,
    derivedPatch: deps.patchDerivedChanges ? { entity_id: entityId, oldEntity: cached, newEntity: null } : null,
    countDelta: cached ? -1 : 0,
  }
}

/**
 * Worker 预规范化路径（``_delta`` 已剥离）下，``new_state`` 基于入队时快照计算；
 * 若该实体此刻存在挂起乐观更新，改以 live cached 属性为底叠加透传的 ``changed_attributes``，
 * 避免用旧快照覆盖并发乐观写入的未变更属性（极窄竞态，仅乐观态实体走此分支）。
 */
function overlayAttributesOnOptimistic(
  cached: HaEntityState | null,
  data: WsDeltaChange,
  mergedNew: HaEntityState,
): HaEntityState {
  const attrs = { ...(cached?.attributes || {}), ...data.changed_attributes }
  // delta 携带的删除属性同样生效，避免从缓存回填时复活已删除的属性
  if (Array.isArray(data.removed_attributes)) {
    for (const key of data.removed_attributes) delete attrs[key]
  }
  return finalizeMergedEntity({ ...mergedNew, attributes: attrs }) as HaEntityState
}

/**
 * 乐观态结算：与预测一致（或对应 service 确认）才清除乐观标记；否则按字段合并 ——
 * 无关推送（同实体的周期性属性上报）不再提前终结 TTL，由乐观 TTL 回滚兜底。
 */
function reconcileOptimistic(
  deps: EntityStateUpdateDeps,
  entityId: string,
  cached: HaEntityState | null,
  mergedNew: HaEntityState | null,
): HaEntityState | null {
  if (!deps.optimisticState.has(entityId)) return mergedNew
  const entry = deps.optimisticState.get(entityId)
  if (optimisticPushMatches(entry, mergedNew)) {
    deps.clearOptimistic(entityId)
    return mergedNew
  }
  // 推送值本身已满足目标（只是还有别的属性没对上）：记一次「服务端确认过」，
  // TTL 到期时才允许静默收尾。没有这行，到期判定只能看本地乐观投影 → 永远为真。
  if (mergedNew && entry && optimisticExpectationSatisfied(entry.expected, mergedNew)) {
    entry.confirmedByServer = true
  }
  return mergeUnconfirmedOptimistic(cached, mergedNew, entry?.expected)
}

/** 落库：有值写缓存；空值视为删除（HA 侧实体被删/禁用），并先撤掉乐观态避免回滚复活。 */
function writeEntityState(deps: EntityStateUpdateDeps, entityId: string, mergedNew: HaEntityState | null): void {
  if (mergedNew) {
    deps.entities[entityId] = mergedNew
    return
  }
  // 必须先撤掉乐观态。否则乐观 TTL 到期回滚时会把缓存的旧值写回来 —— 幽灵实体
  // 从「删掉」变成「过几秒自己又出现」，而且之后没有任何推送会再纠正它。
  if (deps.optimisticState.has(entityId)) deps.clearOptimistic(entityId)
  delete deps.entities[entityId]
}

/** 监听器载荷：``shouldNotify`` 判定 + 旧态解析，与单条/批量路径共用。 */
function buildNotifyPayload(
  deps: EntityStateUpdateDeps,
  raw: WsDeltaChange,
  data: WsDeltaChange,
  cached: HaEntityState | null,
  cachedOld: string | undefined,
  mergedNew: HaEntityState | null,
): EntityStateListenerPayload | null {
  const haReportedChange = deps.haStateChanged(data.old_state, mergedNew)
  const shouldNotify = deps.shouldNotifyStateChange({
    cached,
    cachedOld,
    newStateValue: mergedNew?.state,
    oldState: data.old_state,
    newState: mergedNew,
    changedAttributes: raw?._delta ? raw.changed_attributes : data?.changed_attributes,
  })
  if (!shouldNotify) return null
  const oldForListener = deps.resolveListenerOldState({
    haReportedChange,
    oldState: data.old_state,
    cached,
  })
  return { entity_id: data.entity_id, new_state: mergedNew, old_state: oldForListener }
}

function entityCountDelta(cached: HaEntityState | null, mergedNew: HaEntityState | null): -1 | 0 | 1 {
  const hadEntity = Boolean(cached)
  const hasEntity = Boolean(mergedNew)
  if (!hadEntity && hasEntity) return 1
  return hadEntity && !hasEntity ? -1 : 0
}

function applyEntityChange(deps: EntityStateUpdateDeps, raw: WsDeltaChange): EntityChangeOutcome | null {
  const data = raw?._delta ? normalizeWsBatchChange(raw, deps.entities) : raw
  if (!data?.entity_id || !deps.entityVisible(data.entity_id)) return null

  const cached = deps.entities[data.entity_id] || null
  // 删除事件先于一切合并逻辑处理：``new_state`` 为空会让后面的乐观分支走进
  // ``mergeUnconfirmedOptimistic``（它拿 cached 当底），把「删掉」变成「什么都没发生」。
  // 服务端对删除显式标 ``removed``；把「非 delta 且 new_state 为空」也算删除，是因为
  // 那是服务端唯一会发出的空态载荷（增量 delta 一律带 ``_delta``）。
  if (raw?.removed === true || (!raw?._delta && data.new_state === null)) {
    return removalOutcome(deps, data.entity_id, cached)
  }
  // 乱序保护：先发出、后到达的推送不能把新状态写回旧值。丢掉整条（连同其属性级变更）
  // 是对的 —— 本地已有一条**更新**的完整状态，它必然包含了这条旧推送的全部信息。
  if (isStaleState(data.changed_at ?? raw.changed_at, cached)) return null
  const cachedOld = cached?.state
  const hadOptimistic = deps.optimisticState.size > 0 && deps.optimisticState.has?.(data.entity_id)
  let mergedNew = finalizeMergedEntity(raw?._delta ? mergeWsStateChange(cached, raw) : data.new_state)
  if (!raw?._delta && hadOptimistic && data?.changed_attributes && mergedNew) {
    mergedNew = overlayAttributesOnOptimistic(cached, data, mergedNew)
  }
  mergedNew = reconcileOptimistic(deps, data.entity_id, cached, mergedNew)
  writeEntityState(deps, data.entity_id, mergedNew)
  deps.markEntityCacheDirty?.(data.entity_id)

  const notifyPayload = buildNotifyPayload(deps, raw, data, cached, cachedOld, mergedNew)
  const derivedPatch: EntityPatch | null = deps.patchDerivedChanges
    ? { entity_id: data.entity_id, oldEntity: cached, newEntity: mergedNew || null }
    : null

  return {
    entityId: data.entity_id,
    mergedNew,
    notifyPayload,
    derivedPatch,
    countDelta: entityCountDelta(cached, mergedNew),
  }
}

export function applyEntityStateUpdate(deps: EntityStateUpdateDeps, data: WsDeltaChange): void {
  const outcome = applyEntityChange(deps, data)
  if (!outcome) return

  deps.patchProjectionsFromChanges?.([{ entity_id: outcome.entityId }])

  if (outcome.notifyPayload) {
    notifyStateListener(getListenerDeps(deps), outcome.notifyPayload, {
      immediate: isImmediateListenerEntity(outcome.entityId),
    })
  }

  if (outcome.countDelta !== 0) {
    deps.totalCount.value = Math.max(0, deps.totalCount.value + outcome.countDelta)
  }

  if (deps.patchDerivedChanges) {
    if (outcome.derivedPatch) deps.patchDerivedChanges([outcome.derivedPatch])
  } else {
    deps.scheduleRebuildDerived()
  }
  if (!deps.entitiesCacheHydrated.value) deps.schedulePersistEntityCache()
  // 传入实体 ID：仅递增该实体与其所属域的版本号，避免全局扇出
  deps.bumpEntityStateRevision?.(outcome.entityId)
}

export function applyEntityStatesBatch(deps: EntityStateUpdateDeps, changes: WsDeltaChange[]): void {
  if (!changes?.length) return
  let countDelta = 0
  // 本批次实际写入的实体 ID 集合（用于逐实体递增版本号，粒度化失效）
  const updatedIds: string[] = []
  const notifications: EntityStateListenerPayload[] = []
  const derivedPatches: EntityPatch[] = []

  for (let i = 0; i < changes.length; i++) {
    const outcome = applyEntityChange(deps, changes[i])
    if (!outcome) continue
    if (outcome.notifyPayload) notifications.push(outcome.notifyPayload)
    countDelta += outcome.countDelta
    updatedIds.push(outcome.entityId)
    if (outcome.derivedPatch) derivedPatches.push(outcome.derivedPatch)
  }

  if (countDelta !== 0) {
    deps.totalCount.value = Math.max(0, deps.totalCount.value + countDelta)
  }

  if (deps.patchProjectionsFromChanges && derivedPatches.length) {
    deps.patchProjectionsFromChanges(derivedPatches.map((p) => ({ entity_id: p.entity_id })))
  }

  if (notifications.length) {
    const listenerDeps = getListenerDeps(deps)
    const batched: EntityStateListenerPayload[] = []
    const seenImmediate = new Set<string>()
    for (let i = 0; i < notifications.length; i++) {
      const payload = notifications[i]
      if (isImmediateListenerEntity(payload.entity_id)) {
        const fp = stateListenerPayloadFingerprint(payload)
        if (seenImmediate.has(fp)) continue
        seenImmediate.add(fp)
        dispatchStateListener(payload, listenerDeps.logger)
      } else {
        batched.push(payload)
      }
    }
    if (batched.length) {
      enqueueStateListenerNotifications(listenerDeps, batched)
    }
  }

  if (deps.patchDerivedChanges) {
    if (derivedPatches.length) deps.patchDerivedChanges(derivedPatches)
  } else {
    deps.scheduleRebuildDerived()
  }
  if (!deps.entitiesCacheHydrated.value) deps.schedulePersistEntityCache()
  if (updatedIds.length) {
    if (deps.bumpEntityStateRevisionBatch) {
      deps.bumpEntityStateRevisionBatch(updatedIds)
    } else {
      for (let i = 0; i < updatedIds.length; i++) {
        deps.bumpEntityStateRevision?.(updatedIds[i])
      }
    }
  }
}

/** entity WebSocket：家庭模式 / 通知 / 安防 / 在场 / 能源 / 地震等业务域事件 */
