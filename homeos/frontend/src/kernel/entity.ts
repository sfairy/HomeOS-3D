import type { HaEntity } from '@homeos/shared/ha'
import type { Ref } from 'vue'

/** 实体反向引用（前端类型，与后端 EntityReferencesResponse 对齐）。本文件仅做再导出，实际类型定义与常量位于 @homeos/shared，避免前后端类型不一致。 */
export {
  type EntityReferenceKind,
  type EntityReferenceItem,
  type EntityReferencesResponse,
  type EntityReferenceUnlinkRequest,
  type EntityReferenceUnlinkResult,
  ENTITY_REFERENCE_KIND_LABELS,
  ENTITY_REFERENCE_ROLE_LABELS,
  ENTITY_REFERENCE_KIND_ORDER,
  LAYOUT_ENTITY_REFERENCE_KINDS,
  SYSTEM_CONFIG_ENTITY_REFERENCE_KINDS,
  UNLINKABLE_ENTITY_REFERENCE_KINDS,
} from '@homeos/shared/entity'

/** 实体 store 运行时类型：HA 实体快照、WebSocket 同步、派生索引、缓存与依赖接口。 */

/** 展示名/读属性用的实体形（完整 HA 状态或户型图轻量快照） */
export type HaEntityView = {
  entity_id?: string
  state?: string
  attributes?: EntitySnapshot['attributes']
  last_changed?: string
  last_updated?: string
}

/** HA 实体运行时快照：线协议 HaEntity + 前端乐观更新标记 */
export interface HaEntityState extends HaEntity {
  attributes?: EntitySnapshot['attributes']
  _optimistic?: boolean
}

/** 实体映射表（entity_id -> HaEntityState） */
export type EntitiesMap = Record<string, HaEntityState>

/** 派生索引 Worker 输入的紧凑实体投影：仅保留 applyEntityDerivedKey 实际消费的字段，避免整份 attributes 跨线程克隆。 */
export interface DerivedEntityProjection {
  state: string
  attributes?: Record<string, unknown>
  last_changed?: string
}

/** 派生 Worker 增量 patch 的投影载荷（old/new 只为派生所需字段）。 */
export interface DerivedEntityPatch {
  entity_id: string
  oldEntity: DerivedEntityProjection | null
  newEntity: DerivedEntityProjection | null
}

/** 实体加载阶段：ready=就绪，hydrating=从缓存水合中，rebuilding=重建派生索引中 */
export type EntityLoadPhase = 'ready' | 'hydrating' | 'rebuilding'

/** onStateChanged / dispatchStateListener 事件载荷 */
export interface EntityStateListenerPayload {
  entity_id: string // 实体 ID
  new_state: HaEntityState | null // 新状态（实体被移除时为 null）
  old_state: HaEntityState | null // 旧状态（首次出现时为 null）
}

/** 实体状态变化监听回调类型 */
export type EntityStateListenerFn = (payload: EntityStateListenerPayload) => void

/** 注册状态监听器的选项 */
export interface RegisterStateListenerOptions {
  entityIds?: string | string[] // 监听的实体 ID（单个、数组或不传=全部）
  domains?: string[] // 监听的实体域列表
}

/** 派发状态监听器时所需的参数（用于计算 old/new 状态） */
export interface EntityStateNotifyArgs {
  cached: HaEntityState | null | undefined // 当前缓存实体
  cachedOld: string | undefined // 缓存中的旧状态值
  newStateValue: string | undefined // 新状态值
  oldState: HaEntityState | null | undefined // 旧实体快照
  newState: HaEntityState | null | undefined // 新实体快照
  changedAttributes?: Record<string, unknown> // 变化的属性集
}

/** 解析监听器 old_state 时所需的参数 */
export interface ResolveListenerOldStateArgs {
  haReportedChange: boolean // 是否为 HA 上报的变化（区分乐观更新回滚）
  oldState: HaEntityState | null | undefined // 传入的旧状态
  cached: HaEntityState | null | undefined // 缓存中的实体
}

/** IndexedDB 实体快照缓存条目 */
export interface EntityCacheSnapshot {
  entities: HaEntityState[] // 缓存的实体列表
  savedAt: number // 缓存保存时间戳（毫秒）
}

/** 缓存条目附带的用户上下文（用于权限隔离） */
export interface EntityCacheAccessUser {
  restrictions?: string[] // 实体访问白名单
}

/** 实体状态监听器日志接口（供注入自定义 logger） */
export interface EntityStateListenerLogger {
  error: (msg: string, ...args: unknown[]) => void // 错误日志
}

/** 监听器刷新依赖（flush 时所需） */
export interface EntityStateListenerFlushDeps {
  logger: EntityStateListenerLogger // 日志记录器
}

/** WebSocket 实体同步运行态（分块接收与增量计数） */
export interface EntitySocketSyncState {
  initialStatesReceived: boolean // 是否已收到初始全量状态
  restFallbackTimer: ReturnType<typeof setTimeout> | null // REST 兜底拉取定时器
  loadingFallbackTimer: ReturnType<typeof setTimeout> | null // 加载兜底定时器
  incrementalToken: unknown // 增量分块令牌（用于校验分块归属同一批）
  incrementalExpected: number // 本批增量分块预期总数
  /** 已收到的分块实体数（按 WS 事件计数，含尚未 apply 的块） */
  incrementalReceivedCount: number
  /** 尚未完成 merge 的分块 apply 数（requestIdleCallback 异步路径） */
  pendingChunkApplies: number
  /** 本批 INITIAL_STATES_END 是否已进入收尾（防止重叠 END 二次回退） */
  incrementalEndScheduled: boolean
  /** 服务端主动断开后的自动重连定时器（由统一同步定时器清理）。 */
  reconnectTimer?: ReturnType<typeof setTimeout> | null
  /** 服务端主动断开后的指数退避重连定时器。 */
  serverReconnectTimer?: ReturnType<typeof setTimeout> | null
  /** replay_truncated 后等待服务端 WS 全量快照的兜底定时器。 */
  replayResyncFallbackTimer?: ReturnType<typeof setTimeout> | null
  /** 连接世代：connect / disconnect 时递增，避免旧连接的回放兜底回调触发。 */
  connectionEpoch?: number
  /** 本批分块同步中「已经到达 chunk」的实体 id 集合。 */
  chunkedEntityIds?: Set<string>
  /** 分块批次进行中、实体基线尚未到达的 delta：暂存到对应 chunk 落地后再合并。超出上限的部分直接丢弃（等下一次全量兜底），避免异常流量把内存顶爆。 */
  pendingPreChunkDeltas?: Record<string, unknown>[]
}

/** WebSocket 事件追踪（去重与顺序校验） */
export interface EntitySocketTrack {
  lastSocketEventAt: number // 最近一次 socket 事件时间戳（毫秒）
  lastEventId: number // 最近事件 ID（用于去重）
  stateVersion?: number // 状态版本号（用于并发控制）
}

export type HaLinkStatus = 'unknown' | 'connected' | 'disconnected' | 'reconnecting'

/** 实体 store 暴露给 socket 处理器的响应式引用集合 */
interface EntitySocketRefs {
  loading: Ref<boolean> // 是否加载中
  totalCount: Ref<number> // 实体总数
  reconnecting: Ref<boolean> // 是否重连中
  /** HA 连接状态的「最后一条权威播报」（来自后端 ``ha_status`` 事件）。 */
  haStatus: Ref<HaLinkStatus>
  entitiesStale: Ref<boolean> // 实体是否过期（需重新拉取）
  haQueueDroppedTotal?: Ref<number> // HA 队列丢弃总数（背压统计）
  lastQueueDropAt?: Ref<string | null> // 最近一次队列丢弃时间
  entitiesCacheHydrated: Ref<boolean> // 是否已完成缓存水合
  entitiesCacheSavedAt?: Ref<number | null> // 缓存最近保存时间戳
}
/** 安防进入延时 payload（`security_entry_pending` / `security_entry_resolved` 共用）。`pending=true` 时前端显示倒计时；`resolved` 事件用 `reason` 区分撤防取消与到点派发，`alarmed` 表示这次窗口是否以真实告警收尾。 */
export interface SecurityEntryPendingSocketPayload {
  pending?: boolean
  entityId?: string
  entityIds?: string[]
  friendlyName?: string
  friendlyNames?: string[]
  zoneIds?: string[]
  zoneNames?: string[]
  delaySeconds?: number
  startedAt?: number
  deadlineAt?: number
  merged?: boolean
  reason?: 'cancelled' | 'expired'
  alarmed?: boolean
  timestamp?: number
}

/** 实体 store 暴露给 socket 处理器的动作集合 */
interface EntitySocketActions {
  clearHaDisconnectDebounce: () => void
  startHaDisconnectDebounce: () => void // 启动 HA 断连防抖
  scheduleHaStatusProbe?: () => void
  setConnected: (connected: boolean) => void // 设置连接状态
  fetchEntitiesFallback: (reason: string, opts?: { force?: boolean; quiet?: boolean }) => Promise<boolean> // REST 兜底拉取实体
  /** 背压建议时优先增量；成功返回 true 则跳过全量 REST */
  requestSoftResync?: (reason?: string) => Promise<boolean>
  /** 实体目录变更（HA 侧新增 / 删除实体、注册表刷新）后的轻量校准。 */
  refreshEntityCatalog?: (reason?: string) => Promise<boolean>
  initStates: (entities: HaEntityState[], opts?: { force?: boolean; reason?: string }) => void // 初始化实体状态
  beginIncrementalInitialStates?: (expected: number) => unknown // 开始增量分块接收
  mergeInitialStatesChunk?: (list: HaEntityState[], token: unknown, expected: number) => void // 合并分块
  finishIncrementalInitialStates?: (token: unknown, expected: number) => void // 完成分块接收
  onEntitiesStale?: () => void // 实体过期回调
  /** 回滚全部乐观更新（队列丢弃 / 背压时） */
  rollbackAllOptimistic?: () => number
  /** F10：状态队列丢包并对齐后，按真值结清仍挂着的乐观态 */
  confirmOptimisticAfterResync?: (reason?: string) => number
  updateStatesBatch: (changes: Record<string, unknown>[]) => void // 批量更新状态
  schedulePersistEntityCache: () => void // 调度持久化实体缓存（防抖）
  scheduleRebuildDerived: () => void // 调度重建派生索引（防抖）
  entityVisible: (entityId: string) => boolean // 实体对当前用户是否可见
  addRemoteNotification: (data: Record<string, unknown>) => void // 添加远程通知
  refreshSecurityPanelFromSocket: () => void // 从 socket 刷新安防面板
  applySecurityModeFromSocket?: (data: { mode?: string; zones?: string[] }) => void // 从 socket 应用安防模式
  applySecurityEntryPendingFromSocket?: (data: SecurityEntryPendingSocketPayload) => void // 进入延时开始/合并
  applySecurityEntryResolvedFromSocket?: (data: SecurityEntryPendingSocketPayload) => void // 进入延时结束
  refreshNotificationsFromSocket?: () => void // 从 socket 刷新通知
  refreshEventLogFromSocket?: () => void // 从 socket 刷新事件日志
  appNotify: (message: string, type?: string) => void // 应用内通知
}

/** 模式相关监听器集合（home 模式切换） */
interface EntitySocketModeListeners {
  homeModeListeners: Array<(payload: unknown) => void> // 回家模式监听器列表
}

/** socket 处理器上下文（注入 store 状态与动作） */
export interface EntitySocketHandlerContext {
  logger: EntityStateListenerLogger & {
    info: (msg: string, ...args: unknown[]) => void // 信息日志
    warn: (msg: string, ...args: unknown[]) => void // 警告日志
    debug?: (msg: string, ...args: unknown[]) => void // 调试日志（可选）
  }
  getInitialStatesWaitMs: () => number // 获取初始状态等待超时（毫秒）
  getPreloadPromise: () => Promise<boolean> | null // 获取预加载 Promise
  refs: EntitySocketRefs // 响应式引用集合
  entities: EntitiesMap // 实体映射表
  track: EntitySocketTrack // 事件追踪
  actions: EntitySocketActions // 动作集合
  listeners: EntitySocketModeListeners // 模式监听器
}

/** 路由/布局精简实体投影（组件层只读展示字段） */
export interface EntityProjection {
  entity_id: string // 实体 ID
  state: string // 状态值
  domain: string // 实体域
  friendly_name: string // 友好名称
  isOn: boolean // 是否开启（已归一化判断）
  attributes: Record<string, unknown> // 属性集
}

/** 实体投影变化事件（仅携带 entity_id，组件自行查表） */
export interface EntityProjectionChange {
  entity_id: string // 变化的实体 ID
}

/** 派生索引增量 patch（含旧/新实体快照） */
export interface EntityPatch {
  entity_id: string // 实体 ID
  oldEntity: HaEntityState | null // 旧实体快照（首次出现时为 null）
  newEntity: HaEntityState | null // 新实体快照（被移除时为 null）
}

/** 乐观更新预测值 */
export interface OptimisticPrediction {
  state?: string // 预测状态值
  attributes?: Record<string, unknown> // 预测属性集
}

/** 派生快照（在线数、灯/空调计数、电池/离线列表、传感器索引等） */
export interface DerivedSnapshot {
  online?: number // 在线设备数
  lightCount?: number // 灯具数
  climateCount?: number // 空调/气候设备数
  batteryList?: DerivedBatteryEntry[] // 电池设备列表（元素是派生条目，**不是**完整 HaEntityState）
  offlineList?: DerivedOfflineEntry[] // 离线设备列表（同上）
  sensorIndex?: Record<string, string[]> // 传感器索引（域 -> entity_id 列表）
  domainCounts?: Record<string, number> // 域计数
  domainEntityIndex?: Record<string, string[]> // 域实体索引
}

/** 电池设备条目（Worker 增量 patch 传输用） */
export interface DerivedBatteryEntry {
  entity_id: string // 实体 ID
  name: string // 展示名
  level: number // 电量百分比
  domain: string // 实体域
}

/** 离线设备条目（Worker 增量 patch 传输用） */
export interface DerivedOfflineEntry {
  entity_id: string // 实体 ID
  name: string // 展示名
  domain: string // 实体域
  last_changed: string // 最近变化时间
}

/** 派生索引增量 patch（Worker 端计算、主线程增量应用）。只携带受影响域的计数变化、成员增删与二级索引增删，避免整域数组回传和主线程重建 Set。 */
export interface DerivedSnapshotPatch {
  epoch: number // Worker 基线版本号
  counts: {
    online: number // 在线设备数
    lightCount: number // 灯具数
    climateCount: number // 空调/气候设备数
  }
  domainCounts: Record<string, number> // 受影响域 -> 新计数
  domainEntityAdded: Record<string, string[]> // 受影响域 -> 新增实体 ID
  domainEntityRemoved: Record<string, string[]> // 受影响域 -> 移除实体 ID
  sensorAdded: Record<string, string[]> // 受影响 sensor 域 -> 新增实体 ID
  sensorRemoved: Record<string, string[]> // 受影响 sensor 域 -> 移除实体 ID
  batteryAdded: DerivedBatteryEntry[] // 新增电池设备
  batteryRemoved: string[] // 移除的电池设备 ID
  offlineAdded: DerivedOfflineEntry[] // 新增离线设备
  offlineRemoved: string[] // 移除的离线设备 ID
}

/** 派生快照目标（响应式容器，供 store 持有） */
export interface DerivedSnapshotTargets {
  onlineCount: Ref<number> // 在线设备数
  lightCount: Ref<number> // 灯具数
  climateCount: Ref<number> // 空调/气候设备数
  sensorIndex: Map<string, string[]> // 传感器索引
  domainCounts: Map<string, number> // 域计数
  domainEntityIndex: Map<string, Set<string>> // 域实体索引
  batteryDevices: DerivedBatteryEntry[] // 电池设备列表（派生条目，不是完整 HaEntityState）
  offlineDevices: DerivedOfflineEntry[] // 离线设备列表（派生条目，不是完整 HaEntityState）
}

/** 派生 Worker API（Web Worker 中执行重建/增量 patch） */
export interface DerivedWorkerApi {
  rebuildDerivedSnapshot: (
    entities: Record<string, DerivedEntityProjection>,
    opts?: { deferSecondary?: boolean },
  ) => Promise<{ epoch: number; snapshot: DerivedSnapshot }> // 全量重建派生快照（建立基线）
  patchDerivedSnapshot: (
    patches: DerivedEntityPatch[],
    opts?: { deferSecondary?: boolean; expectedEpoch: number },
  ) => Promise<DerivedSnapshotPatch | null> // 增量 patch 派生索引（无基线/失步时返回 null）
}

/** 实体 store 日志接口 */
export interface EntityStoreLogger {
  debug: (message: string, ...args: unknown[]) => void // 调试日志
  info: (message: string, ...args: unknown[]) => void // 信息日志
  warn: (message: string, ...args: unknown[]) => void // 警告日志
  error: (message: string, ...args: unknown[]) => void // 错误日志
}

/** 实体初始化选项 */
export interface EntityInitOptions {
  fromCache?: boolean // 是否来自缓存水合
  force?: boolean // 是否强制覆盖
  reason?: string // 初始化原因（日志用）
  deferredRemainder?: HaEntityState[] | null // 延迟处理的剩余实体
  quiet?: boolean // 是否静默（不触发通知）
}

/** 快照接受选项（用于判断是否采纳新快照） */
export interface SnapshotAcceptOptions {
  force?: boolean // 是否强制接受
  fromCache?: boolean // 是否来自缓存
  quiet?: boolean // 是否静默
  reason?: string // 接受原因（日志用）
}
/** 实体初始化依赖（注入给 init 函数） */
export interface EntityInitDeps {
  entities: EntitiesMap // 实体映射表
  friendlyNamesMap: Record<string, string> // 友好名称映射
  totalCount: Ref<number> // 实体总数
  loading: Ref<boolean> // 加载状态
  entitiesCacheHydrated: Ref<boolean> // 缓存水合状态
  entitiesStale: Ref<boolean> // 实体过期状态
  entityLoadProgress: Ref<number> // 加载进度（0-100）
  entityLoadPhase: Ref<EntityLoadPhase> // 加载阶段
  entityVisible: (entityId: string) => boolean // 实体可见性判断
  logger: EntityStoreLogger // 日志记录器
  initStatesBatchSize: () => number // 初始化批次大小
  largeEntityThreshold: () => number // 大实体数阈值（触发分块/Worker）
  scheduleRebuildDerived: () => void // 调度重建派生
  setConnected: (status: boolean) => void // 设置连接状态
  clearAllEntities: () => void // 清空所有实体
  cancelPersistCacheTimer: () => void // 取消缓存持久化定时器
  persistEntityCacheNow: () => Promise<void> // 立即持久化缓存
  /** 当前访问权限指纹（restrictions），变化时强制接受缩小快照并清除陈旧数据 */
  restrictionsVersion?: () => string
}

/** 实体动作依赖（注入给 callService 等动作） */
export interface EntityActionsDeps {
  apiClient: {
    post: (url: string, data?: unknown, config?: { timeout?: number }) => Promise<{ data: unknown }> // POST 请求
  }
  entities: EntitiesMap // 实体映射表
  forecasts: Record<string, unknown[]> // 预测数据缓存
  logger: EntityStoreLogger // 日志记录器
  applyOptimistic: (entityId: string, predicted: OptimisticPrediction) => void // 应用乐观更新
  rollbackOptimistic: (entityId: string) => void // 回滚乐观更新
  bumpEntityStateRevision: (entityId?: string) => void // 触发状态版本号变更（通知监听器）
  emitStateListeners: (entityId: string, newState: HaEntityState | null, oldState: HaEntityState | null) => void // 派发状态监听事件
  isEntityAllowed: (entityId: string) => boolean // 判断实体是否可见（单一管理员模型下可见即可控）
  isAuthenticated: () => boolean // 是否已认证
  isHaConnected: () => boolean // HA 是否已连接
  callDedupWindowMs: () => number // 调用去重窗口（毫秒）
  /** 派生索引增量 patch（REST 回填覆盖缓存时同步维护，避免派生索引陈旧） */
  patchDerivedChanges?: (changes: EntityPatch[]) => void
  /** 投影增量 patch（REST 回填覆盖缓存时同步维护） */
  patchProjectionsFromChanges?: (changes: Array<{ entity_id: string }>) => void
  /** 乐观态表：REST 确认时据此判定预测是否已达成（只用到 expected 字段） */
  optimisticState?: Map<string, { expected?: OptimisticPrediction }>
  /** 结清某实体的乐观态（清 TTL 定时器 + 记录） */
  clearOptimistic?: (entityId: string) => void
  /** 命令下发返回后重排 TTL：确认窗口从响应到达起算，而非点击时刻 */
  touchOptimistic?: (entityId: string) => void
}

/** 乐观更新依赖 */
export interface EntityOptimisticDeps {
  entities: EntitiesMap // 实体映射表
  optimisticTtlMs: () => number // 乐观更新 TTL（毫秒）
  patchDerivedChanges: (changes: EntityPatch[]) => void // patch 派生索引
  patchProjectionsFromChanges: (changes: EntityProjectionChange[], entitiesMap: EntitiesMap) => void // patch 投影
  emitStateListeners: (entityId: string, newState: HaEntityState | null, oldState: HaEntityState | null) => void // 派发状态监听事件
  bumpEntityStateRevision: (entityId?: string) => void // 触发状态版本号变更
  /** 单实体 REST 校正（TTL 回滚后拉真值，避免长期停留在陈旧备份） */
  fetchEntityState?: (entityId: string) => Promise<HaEntityState | null>
}

/** 派生索引依赖 */
export interface EntityDerivedDeps {
  getEntities: () => EntitiesMap // 获取实体映射表
  getChunkSize: () => number // 获取分块大小
  getRebuildDebounceMs?: () => number // 获取重建防抖时间（毫秒）
  getPatchDebounceMs?: () => number // 获取 patch 防抖时间（毫秒）
  getDeferSecondaryIndexes: () => boolean // 是否延迟构建二级索引
  getUseWorkerDerived?: () => boolean // 是否使用 Worker 计算派生
  batteryDevices: DerivedBatteryEntry[] // 电池设备列表（派生条目，不是完整 HaEntityState）
  offlineDevices: DerivedOfflineEntry[] // 离线设备列表（派生条目，不是完整 HaEntityState）
  onProgress?: () => void // 进度回调
  onDerivedComplete?: () => void // 派生完成回调
  onSecondaryComplete?: () => void // 二级索引完成回调
}

/** REST 兜底拉取依赖 */
export interface EntityRestFallbackDeps {
  apiClient: {
    get: (
      url: string,
      config?: { params?: Record<string, unknown>; timeout?: number },
    ) => Promise<{ data: Record<string, unknown> }> // GET 请求
  }
  entities: EntitiesMap // 实体映射表
  totalCount: Ref<number> // 实体总数
  connected: Ref<boolean> // 连接状态
  entitiesStale: Ref<boolean> // 实体过期状态
  entityVisible: (entityId: string) => boolean // 实体可见性判断
  countVisibleEntities: (entityList: HaEntityState[]) => number // 统计可见实体数
  shouldAcceptEntitySnapshot: (incomingVisible: number, opts?: SnapshotAcceptOptions) => boolean // 是否接受快照
  initStates: (entityList: HaEntityState[], opts?: EntityInitOptions) => void // 初始化状态
  initStatesBatchSize: () => number // 初始化批次大小
  setConnected: (status: boolean) => void // 设置连接状态
  scheduleRebuildDerived: () => void // 调度重建派生
  schedulePersistEntityCache: () => void // 调度持久化缓存
  ingestEntitySnapshot: (entity: HaEntityState) => void // 摄入单个实体快照
  socketTrack: EntitySocketTrack // 事件追踪
  logger: EntityStoreLogger // 日志记录器
  isAuthenticated?: () => boolean // 是否已认证
  ensureWsConnected?: () => void // 确保 WS 已连接
}

/** 实体 store 性能统计 */
export interface EntityPerfStats {
  derivedRebuilds: number // 派生索引重建次数
  wsBatchCount: number // WS 批量处理次数
  lastWsBatchSize: number // 最近一次 WS 批量大小
  listenerCount: number // 状态监听器数量
  /** 关键域 apply 次数 */
  criticalApplyCount: number
  /** 最近一次关键域 apply 耗时（毫秒） */
  lastCriticalApplyMs: number
  /** 最近一次非关键 apply 耗时（毫秒） */
  lastSensorApplyMs: number
}

/** 远程通知条目（展示用） */
export interface RemoteNotificationEntry {
  id: string // 通知唯一 ID
  level: string // 通知级别（如 info / warning / error）
  message: string // 通知内容
  source: string // 通知来源
  time: string // 展示时间
  createdAt?: string
  deliveredAt?: string // 投递时间（ISO 字符串）
  read: boolean // 是否已读
  actionPrompt?: string // 系统主动提醒携带的可执行指令（一键交给管家处理）
}

/** 远程通知载荷（WS 推送 / API 返回原始形态） */
export interface RemoteNotificationPayload {
  id?: string // 通知唯一 ID
  level?: string // 通知级别
  message?: string // 通知内容
  source?: string // 通知来源
  createdAt?: string | Date // 创建时间
  deliveredAt?: string | Date // 投递时间
  read?: boolean // 是否已读
  actionPrompt?: string // 可执行指令（仅系统提醒会写入）
}

/** 实体订阅依赖 */
export interface EntitySubscriptionDeps {
  logger: EntityStoreLogger // 日志记录器
  perfStats: EntityPerfStats // 性能统计
}

/** 实体传输层依赖（WS / REST 连接管理） */
export interface EntityTransportDeps {
  logger: EntityStoreLogger // 日志记录器
  loading: Ref<boolean> // 加载状态
  totalCount: Ref<number> // 实体总数
  entities: EntitiesMap // 实体映射表
  track: EntitySocketTrack // 事件追踪
  getInitialStatesWaitMs: () => number // 初始状态等待超时
  hydrateFromEntityCache: () => Promise<boolean> // 从缓存水合
  fetchEntitiesFallback: (reason: string, opts?: { quiet?: boolean }) => Promise<boolean> // REST 兜底
  isAuthenticated?: () => boolean // 是否已认证
  persistCacheDirty?: () => boolean // 缓存是否有未持久化变更
  persistEntityCacheNow: () => Promise<void> // 立即持久化缓存
  cancelPersistCacheTimer: () => void // 取消持久化定时器
  clearHaDisconnectDebounce: () => void // 清除 HA 断连防抖
  /** 取消待执行的 HA 状态核对（登出 / 主动断开时避免误收降级态） */
  clearHaStatusProbe?: () => void
  setConnected: (status: boolean) => void // 设置连接状态
  refs: EntitySocketRefs // 响应式引用集合
  actions: EntitySocketActions // 动作集合
  listeners: EntitySocketModeListeners // 模式监听器
  onTransportReady?: () => void // 传输就绪回调
}

/** HA 实体快照（户型图/列表等轻量引用）。仅包含展示所需的最小字段，避免在全量实体快照场景下传输冗余数据。 */
export interface EntitySnapshot {
  state?: string // 实体状态值
  attributes?: {
    friendly_name?: string // 友好名称（HA 内置属性）
    area_id?: string // 区域 ID
    area_name?: string // 区域名称
    unit_of_measurement?: string // 计量单位
    [key: string]: unknown // 其它 HA 属性（动态扩展）
  }
}
