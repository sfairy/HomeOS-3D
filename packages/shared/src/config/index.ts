/**
 * 本文件由 2 个模块合并而成（台账见 docs/analysis/refactor/report.md）。
 *
 * 合并依据：index.ts 对 model.ts 做了完整转发（具名清单逐项覆盖 / export*），合并后公共导出面完全不变，只是去掉一层 barrel 转发。原文件：
 *   - index.ts
 *   - model.ts
 */
import type { EnvSensorMap, EnvSensorMapEntry } from '../room/catalog'

/* ===== 以下来自 index.ts ===== */
/** `config` 域的公开面：由根 barrel（`src/index.ts`）转发，调用方仍可只 import `@homeos/shared`。 */

/* ===== 以下来自 model.ts ===== */
/**
 * `config` 域的实现：前端公开配置的形状与分节归一。
 *
 * 这些模块只被同目录 `index.ts` 一起转出（唯一消费者），合成一处后 `index.ts`
 * 仍是唯一公开面，调用方写法不变。
 */

/* ------------------------------------------------------------------
 * client-power-wake-util
 * ------------------------------------------------------------------ */

/** - 判定充电器开关由关变开（isSwitchOffToOn，仅认明确 off→on）； */
/** 抽取人来亮屏公开配置时只需 id / 充电器实体 / 开关；其余字段可缺省 */
export type ClientPowerWakeSourceClient = {
  id?: string
  chargerSwitchEntityId?: string
  presenceWakeEnabled?: boolean
}

/** 完整 ClientPowerSettings.clients，或仅含唤醒字段的宽松结构 */
export type ClientPowerWakeSource =
  | Pick<ClientPowerSettings, 'clients'>
  | {
      clients?: ClientPowerWakeSourceClient[] | null
    }

/** 公开配置中的人来亮屏绑定（无密钥） */
export interface ClientPowerWakeClientPublic {
  id: string
  chargerSwitchEntityId: string
  presenceWakeEnabled: boolean
}

/**
 * 对外公开的「人来亮屏」绑定配置（剔除 reportToken 等私密字段）。
 * 后端下发给前端做屏保唤醒判断的只读结构；clients 已按 presenceWakeEnabled=false 过滤。
 */
export interface ClientPowerWakePublic {
  /** 客户端人来亮屏绑定列表（空数组表示未配置任何客户端） */
  clients: ClientPowerWakeClientPublic[]
}

function normState(state: string | null | undefined): string {
  return String(state || '')
    .trim()
    .toLowerCase()
}

/** 仅认明确的关 → 开；首次快照 / unavailable / 保持 on 都不算 */
export function isSwitchOffToOn(oldState: string | null | undefined, newState: string | null | undefined): boolean {
  return normState(oldState) === 'off' && normState(newState) === 'on'
}

/**
 * 屏保可见时，充电器开关由关变开则应退出屏保。
 * 开关保持开启时返回 false，空闲超时仍按原逻辑进入屏保。
 */
export function shouldDismissScreensaverOnChargerSwitch(opts: {
  screensaverVisible: boolean
  oldState?: string | null
  newState?: string | null
}): boolean {
  if (!opts.screensaverVisible) return false
  return isSwitchOffToOn(opts.oldState, opts.newState)
}

/**
 * 从完整的客户端电源配置中抽取对外公开（无密钥）的人来亮屏绑定子集。
 * 过滤掉 presenceWakeEnabled 显式为 false 的客户端，以及 id 或充电器实体缺失的无效项。
 *
 * @param clientPower 完整 ClientPowerSettings 的 clients 子集，或仅含唤醒字段的宽松结构
 * @returns 公开的 ClientPowerWakePublic（clients 数组永不为 null；空时返回 { clients: [] }）
 * @throws 不抛异常；任何非法输入均返回空 clients 的结构
 */
export function buildClientPowerWakePublic(
  clientPower: ClientPowerWakeSource | null | undefined,
): ClientPowerWakePublic {
  const clients: ClientPowerWakeClientPublic[] = []
  for (const row of clientPower?.clients || []) {
    const id = String(row?.id || '').trim()
    const chargerSwitchEntityId = String(row?.chargerSwitchEntityId || '').trim()
    if (!id || !chargerSwitchEntityId) continue
    if (row.presenceWakeEnabled === false) continue
    clients.push({
      id,
      chargerSwitchEntityId,
      presenceWakeEnabled: true,
    })
  }
  return { clients }
}

/**
 * 按 clientId 解析其绑定的充电器开关 entity_id（用于屏保唤醒订阅）。
 * 客户端不存在或 presenceWakeEnabled === false 时返回空串。
 */
export function resolveChargerSwitchWakeEntityId(
  wake: ClientPowerWakePublic | null | undefined,
  clientId: string,
): string {
  const id = String(clientId || '').trim()
  if (!id) return ''
  const row = (wake?.clients || []).find((c) => c.id === id)
  if (!row || row.presenceWakeEnabled === false) return ''
  return String(row.chargerSwitchEntityId || '').trim()
}

/** 本机人来亮屏开关解析结果（精确匹配 / 单机回退 / 未匹配） */
export type ChargerWakeResolveKind = 'exact' | 'single_client_fallback' | 'unmatched'

/** 本机人来亮屏绑定解析：entityId 为空时不应订阅 */
export interface ChargerWakeResolveResult {
  entityId: string
  kind: ChargerWakeResolveKind
}

function wakeEnabledClients(wake: ClientPowerWakePublic | null | undefined): ClientPowerWakeClientPublic[] {
  const out: ClientPowerWakeClientPublic[] = []
  for (const row of wake?.clients || []) {
    if (row.presenceWakeEnabled === false) continue
    const chargerSwitchEntityId = String(row.chargerSwitchEntityId || '').trim()
    if (!chargerSwitchEntityId) continue
    out.push({ ...row, chargerSwitchEntityId, presenceWakeEnabled: true })
  }
  return out
}

/**
 * 解析本机应订阅的人来亮屏充电器开关。
 * 先按 clientId 精确匹配；对不上且仅一台启用了人来亮屏时回退到那台（墙屏清缓存/换 kiosk 常见）。
 * 多台终端不回退，避免客厅开关误亮卧室屏。
 */
export function resolveChargerSwitchWakeForDevice(
  wake: ClientPowerWakePublic | null | undefined,
  clientId: string,
): ChargerWakeResolveResult {
  const exact = resolveChargerSwitchWakeEntityId(wake, clientId)
  if (exact) return { entityId: exact, kind: 'exact' }
  const enabled = wakeEnabledClients(wake)
  if (enabled.length === 1) {
    return { entityId: enabled[0].chargerSwitchEntityId, kind: 'single_client_fallback' }
  }
  return { entityId: '', kind: 'unmatched' }
}

/**
 * 按本机 clientId 解析人来亮屏开关 entity_id（含单机回退）。
 * 多终端且 ID 对不上时返回空串。
 */
export function resolveChargerSwitchWakeEntityIdForDevice(
  wake: ClientPowerWakePublic | null | undefined,
  clientId: string,
): string {
  return resolveChargerSwitchWakeForDevice(wake, clientId).entityId
}

/* ------------------------------------------------------------------
 * client-power
 * ------------------------------------------------------------------ */

/**
 * @file client-power.ts
 * @module @homeos/shared/config
 * @brief 客户端智能充放电配置契约（backend app-config clientPower 分区的权威定义）。
 *
 * 前端管理页（@/shared/types/client-power）与后端 AppConfigData.clientPower 均引用本文件，
 * 新增字段时双侧同步修改，避免契约漂移。
 */

/** 客户端自充放电策略（含峰谷错峰与应急充电阈值） */
export interface ClientPowerSelfCharge {
  /** 是否启用自充放电 */
  enabled: boolean
  /** 低电量阈值（百分比，低于则开始充电） */
  lowPercent: number
  /** 高电量阈值（百分比，达到则停止充电） */
  highPercent: number
  /** 峰谷错峰充电：高峰时段暂缓充电（低于 criticalPercent 时仍应急充电） */
  touEnabled?: boolean
  /** 应急充电阈值：低于该值时即使处于高峰也强制充电 */
  criticalPercent?: number
}

/** 单个客户端配置 */
export interface ClientPowerClient {
  /** 客户端唯一 ID */
  id: string
  /** 客户端展示名称 */
  label: string
  chargerSwitchEntityId?: string
  /**
   * 人来亮屏：屏保显示时，该充电器开关由关变开则退出屏保。
   * 开关保持开启时仍按空闲超时进入屏保。默认开启；非屏保时不改动开关。
   */
  presenceWakeEnabled?: boolean
  /** 是否启用该客户端的智能充放电 */
  enabled: boolean
  /** 客户端电量上报令牌（识别上报来源，首次配置后由后端签发） */
  reportToken?: string
  /** 自充放电策略 */
  selfCharge: ClientPowerSelfCharge
}

/** 客户端智能充放电整体设置（对应 AppConfigData.clientPower 分区） */
export interface ClientPowerSettings {
  /** 全局开关 */
  enabled: boolean
  /** 客户端电量上报间隔（秒） */
  reportIntervalSec: number
  /** 客户端失联判定超时（秒） */
  staleTimeoutSec: number
  /** 充放电动作冷却时间（分钟） */
  cooldownMin: number
  /** 联动动作失败重试次数（默认 2） */
  linkageRetryCount: number
  /** 联动动作失败重试间隔（毫秒，默认 5000） */
  linkageRetryDelayMs: number
  /** 已配置的客户端列表 */
  clients: ClientPowerClient[]
}

/**
 * 自充放电默认阈值（前后端共用权威值）。
 * 后端 DEFAULT_APP_CONFIG / client-power 服务阈值兜底与前端表单归一化均引用此常量，避免双侧硬编码漂移。
 */
export const DEFAULT_CLIENT_POWER_SELF_CHARGE: ClientPowerSelfCharge = {
  enabled: true,
  lowPercent: 20,
  highPercent: 80,
  touEnabled: false,
  criticalPercent: 15,
}

/** 客户端智能充放电全局默认（不含客户端列表；enabled 默认关闭，由用户显式启用） */
export const DEFAULT_CLIENT_POWER_SETTINGS: Omit<ClientPowerSettings, 'clients'> = {
  enabled: false,
  reportIntervalSec: 10,
  staleTimeoutSec: 300,
  cooldownMin: 5,
  linkageRetryCount: 2,
  linkageRetryDelayMs: 5000,
}

/* ------------------------------------------------------------------
 * sections
 * ------------------------------------------------------------------ */

/**
 * @file sections.ts
 * @module @homeos/shared/config
 * @brief 前后端共享的 AppConfig 分区契约（渐进收紧 FE soft Record）。
 *
 * 后端仍以 AppConfigData 为权威全量类型；此处导出 FE/设置页/诊断需要的分区。
 */

/** 通知分区（全局勿扰与分级通知开关） */
export type SharedNotificationConfig = {
  /** 勿扰开始小时（0-23）；该小时整起进入静默（生命安全类告警除外） */
  dndStart: number
  /** 勿扰结束小时（0-23）；等于 start 视为全天勿扰 */
  dndEnd: number
  /** 通知中心 / 站内信保留的最大条数（超出后淘汰最旧） */
  maxNotifications: number
  /** 全局通知总开关（关闭时仅生命安全类仍可送达） */
  globalNotifyEnabled: boolean
  /** 重要级别（danger/warn）通知独立开关：即使全局关闭，该开关打开仍可送达 */
  importantNotifyEnabled: boolean
  /** 设备离线提醒开关（离线超冷却后通知） */
  offlineNotifyEnabled: boolean
  /** 低电量提醒开关（电池类设备低电量时通知） */
  lowBatteryNotifyEnabled: boolean
  /** 离线提醒冷却时长（分钟）；同一设备在冷却期内不重复通知 */
  offlineCooldownMin: number
  /** 低电量提醒冷却时长（分钟） */
  lowBatteryCooldownMin: number
}

/** 状态存储分区（状态攒批、增量刷新与 REST 缓存策略） */
export type SharedStateStoreConfig = {
  /** 近期状态变更环形缓冲的最大条数（诊断页/故障回溯用） */
  maxRecentChanges: number
  /** REST 实体查询接口的缓存 TTL（毫秒）；命中缓存时跳过数据库查询 */
  /** 实体状态过期阈值（毫秒）；超过该时长未更新的实体标记为 stale */
  staleThresholdMs: number
  /** 初始同步是否启用关键域优先；true 时按 entity/sync-priority 排序后推，缩短控制类首屏等待 */
  initialStatesPriorityEnabled: boolean
}

/** WebSocket 推送分区（实体状态下发节流与分片） */
export type SharedWsPushConfig = {
  /** 传感器类（sensor/binary_sensor）独立刷新间隔（毫秒）；缺省回退后端内置默认（120ms） */
  sensorFlushIntervalMs?: number
  /** 冷启动与 WS 推送时的关键 domain 清单；这些域优先推送到前端 */
  criticalDomains: string[]
  /** 单次批量推送的最大实体条数（避免单帧过大） */
  stateBatchMax: number
  /** 后端启动后等待 HA 首次同步完成的毫秒数；超时未就绪则先推已有的部分快照 */
  haSyncWaitMs: number
  /** 断连重连后状态历史重放的每块大小（实体条数）；配合分片事件避免大帧 */
  replayChunkSize: number
  /** 非可见实体可不推：仅关键域 + 订阅域 + 钉选，大幅降低冷启动首包体积 */
  coldEntityOnDemand: boolean
  /** 延迟档位：realtime=激进实时 / balanced=平衡 / bulk=批量省电 */
  latencyProfile?: 'realtime' | 'balanced' | 'bulk'
}

/** 命令代理分区（服务调用幂等与清理） */
export type SharedCommandProxyConfig = {
  /** 幂等令牌 TTL（毫秒）；同令牌在该窗口内重复调用仅执行首条 */
  idempotencyTtlMs: number
  /** 过期幂等令牌的清理周期（毫秒）；避免内存中令牌无限累积 */
  idempotencyCleanupIntervalMs: number
}

/** 家庭模式分区（模式触发/执行参数与 UI 入口控制） */
export type SharedHomeModeConfig = {
  /** 同模式连续触发的冷却期（毫秒）；防止实体抖动导致模式反复切换 */
  triggerCooldownMs: number
  /** 模式应用（触发 scene/automation 等）失败时的最大重试次数 */
  applyMaxRetries: number
  /** 触发日志最大保留条数（超出后淘汰最旧；FE 分页/分析用） */
  maxTriggerLogs: number
  /** 模式执行历史（含详细步骤耗时）最大保留条数 */
  maxExecHistory: number
  /** 首页是否显示「离家」快捷按钮（安防模式独立开关时可隐藏） */
  showAwayButton: boolean
  /** 首页是否显示家庭模式切换入口（纯安防用户可隐藏） */
  showHomeMode: boolean
  /**
   * 单选语义（默认开）：家只有一个「当前状态」。
   * 开启后激活任意模式会退出其它家庭状态，只保留叠加活动（用餐 / 影音）。
   * 关掉它才启用「不同互斥组可同时生效」的进阶用法。
   */
  singleActiveMode: boolean
}

/** 能源分区（设置页常用字段：电表绑定、异常检测冷却与预算冷却） */
/** 电量统计粒度：日 / 月 / 年（能源页三档曲线） */
export type EnergyMeterGrain = 'day' | 'month' | 'year'

/** 电量统计口径：传感器清零周期决定哪些粒度能直接读表、哪些只能差分 */
export type EnergyMeterScope =
  /** 终身累计：从装表起只增不减（最稳，日/月/年全部靠差分） */
  | 'total'
  /** 年累计：每年 1 月 1 日清零（年总量可直接读表） */
  | 'year'
  /** 月累计：每月 1 日清零（月总量可直接读表，日曲线靠差分） */
  | 'month'
  /** 日累计：每日 0 点清零（今日用量可直接读表，月/年靠日累计求和） */
  | 'day'

export type SharedEnergyConfig = {
  /** 总电表 entity_id（累计电量 sensor；用于总耗与预算累计） */
  meterEntityId?: string
  /** 主电表的清零周期；决定日/月/年哪一档可以直接读表（默认 total） */
  meterScope?: EnergyMeterScope
  /** 全屋实时功率 entity_id（W/kW；用于当前负荷与功率异常检测，累计电量无法替代） */
  mainPowerEntityId?: string
  /** 月累计电量 entity_id（该档的权威读数：直接读表，主电表不再按差分计月，两者不叠加） */
  monthMeterEntityId?: string
  /** 日累计电量 entity_id（该档的权威读数：直接读表，主电表不再按差分计日，两者不叠加） */
  dayMeterEntityId?: string
  /** 回路子表 entity_id 数组（电量表用于用量分解，功率表用于实时负荷/异常） */
  circuitEntityIds?: string[]
  /** 异常检测学习期天数（首次启用需采集 N 天数据才能建立稳定基线） */
  learningPeriodDays?: number
  /** 学习期起始时间（ISO 字符串）；到期后自动从"学习中"切换为"已激活" */
  learningStartedAt?: string | null
  /** 异常检测冷却（分钟）；同一回路在冷却期内不重复发 alert */
  anomalyCooldownMin?: number
  /** 预算告警冷却（分钟）；避免预算超支期间重复刷屏 */
  budgetAlertCooldownMin?: number
}

/** 室内空气质量（IAQ）：霉变预警 */
export type SharedIaqConfig = {
  /** 霉变风险告警冷却（分钟）；避免高温高湿期间持续提醒 */
  moldAlertCooldownMin: number
}

/** 电价分区（分时 TOU 与阶梯电价双模式） */
export type SharedPricingConfig = {
  /** 电价模式：tiered=阶梯 / fixed=固定单价（启用分时后仍可叠加） */
  pricingMode: 'tiered' | 'fixed'
  /** 固定单价（元/kWh，定价模式=fixed 时使用） */
  fixedPrice: number
  /** 地区电价方案标签（如"上海居民峰谷"，仅展示用） */
  regionLabel: string
  /** 是否启用分时电价（峰/谷独立价格）；关闭后统一按 flatPrice 或阶梯计费 */
  timeOfUseEnabled: boolean
  /** 峰段 1 开始（HH:MM） */
  peakStart1: string
  /** 峰段 1 结束（HH:MM） */
  peakEnd1: string
  /** 峰段 2 开始（HH:MM，可省略表示仅一个峰段） */
  peakStart2: string
  /** 峰段 2 结束（HH:MM） */
  peakEnd2: string
  /** 谷段开始（HH:MM）；可跨日（如 23→7） */
  valleyStart: string
  /** 谷段结束（HH:MM） */
  valleyEnd: string
  /** 峰段单价（元/kWh） */
  peakPrice: number
  /** 谷段单价（元/kWh） */
  valleyPrice: number
  /** 平段单价（元/kWh，非峰非谷时段使用；或 TOU 关闭时的固定价替代） */
  flatPrice: number
  /** 阶梯 1 上限（kWh/月），在此电量内按 tier1Price */
  tier1Kwh: number
  /** 阶梯 1 单价（元/kWh） */
  tier1Price: number
  /** 阶梯 2 单价（元/kWh） */
  tier2Price: number
  /** 阶梯 3 单价（元/kWh） */
  tier3Price: number
}

/** 节律照明 */
export type SharedCircadianConfig = {
  weatherEntityId: string
}

/** 用水监控（异常冷却与主阀 entity_id） */
export type SharedWaterConfig = {
  /** 用水异常告警冷却（分钟）；抑制管道短时波动引起的重复告警 */
  anomalyCooldownMin: number
  /** 主水阀 entity_id（valve.* 或 switch.*；异常联动自动关阀） */
  mainValveEntityId: string
}

export type SharedWebrtcConfig = {
  iceUrls: string
  iceUsername: string
  iceCredential: string
}

/** 前端性能相关分区（后端 AppConfig.frontend） */
export type SharedFrontendConfig = {
  largeEntityThreshold?: number
  initStatesBatchSize?: number
  optimisticTtlMs?: number
  maxStateListeners?: number
  rebuildDebounceMs?: number
  rebuildChunkSize?: number
  [key: string]: unknown
}

/** UI 缩放 / 强调色 / 管家快捷指令（后端 AppConfig.ui） */
export type SharedUiConfig = {
  scaleBaseWidth?: number
  scaleBaseHeight?: number
  accentColor?: string
  /** 智能管家快捷指令；缺省用内置默认，空数组 = 关闭快捷入口 */
  agentQuickPrompts?: SharedAgentQuickPromptConfig[]
  [key: string]: unknown
}

/**
 * 单条快捷指令：`label` 是按钮短文案，`prompt` 才是真正下发的指令。
 * 两者分开是因为停靠栏最窄只有 280~300px，完整指令放不进按钮。
 */
export type SharedAgentQuickPromptConfig = {
  /** 按钮上的短文案（≤ 12 字） */
  label: string
  /** 点击后真正发送给管家的完整指令（≤ 120 字） */
  prompt: string
  /** 悬浮提示 / 读屏说明（≤ 60 字，可省略） */
  hint?: string
}

/** 锁屏 / 屏保（启用开关、空闲超时与视觉；后端 AppConfig.screensaver） */
export type SharedScreensaverConfig = {
  screensaverEnabled?: boolean
  screensaverIdleMs?: number
  scale?: number
  defaultMode?: string
  enableWeatherMode?: boolean
  instantEnter?: boolean
  instantLeave?: boolean
  brightness?: number
  showBrand?: boolean
  showSeconds?: boolean
  showGregorianDate?: boolean
  showLunar?: boolean
  showWeatherIcon?: boolean
  showWeatherDesc?: boolean
  showWeatherStats?: boolean
  showWeatherMeta?: boolean
  [key: string]: unknown
}

/** 房间环境传感器映射（与 room/catalog EnvSensorMap 结构完全对齐，用于 config 分区命名空间） */
export type SharedEnvSensorMap = EnvSensorMap
/** 单个房间的环境传感器映射条目（与 room/catalog EnvSensorMapEntry 对齐） */
export type SharedEnvSensorMapEntry = EnvSensorMapEntry

/** 运维 / EventLog 过滤（FE 设置页常用子集：日志分级、保留、备份等） */
export type SharedOpsConfig = {
  /** 是否启用事件日志分级（按严重级别分类存储与展示） */
  eventLogTierEnabled?: boolean
  /** 是否跳过传感器 timeline 类事件（海量传感器波动会放大日志量，建议开启） */
  eventLogSkipSensorTimeline?: boolean
  /** 是否启用事件日志按 domain / entity_id 的黑白名单过滤 */
  eventLogRecordFilterEnabled?: boolean
  /** 过滤模式：block=黑名单（默认，命中列表不记录）/ allow_domains=白名单（仅列表中 domain 记录） */
  eventLogRecordFilterMode?: 'block' | 'allow_domains'
  /** 黑名单：过滤掉的 domain 列表（仅 block 模式生效） */
  eventLogRecordBlockDomains?: string[]
  /** 白名单：允许记录的 domain 列表（仅 allow_domains 模式生效） */
  eventLogRecordAllowDomains?: string[]
  /** 黑名单：按 entity_id 精确过滤（独立于 domain 过滤，同 entity_id 不记录） */
  eventLogRecordBlockEntityIds?: string[]
  /** 保留数据清理周期（小时）；每小时扫描一次过期记录并归档删除 */
  retentionCleanupIntervalHours?: number
  /** 保留数据删除批次大小（每次批量删除的条数，避免单次 SQL 锁表） */
  retentionDeleteBatchSize?: number
  /** 是否启用自动备份（定时把 AppConfig + 自动化/脚本 YAML 打包为备份） */
  autoBackupEnabled?: boolean
  /** 自动备份保留天数（过期备份自动清理；0 表示永久保留） */
  autoBackupRetainDays?: number
  [key: string]: unknown
}

/** 安防分区（FE 设置 / 在场常用字段：自动布撤防、人员在场与毫米波融合、场景联动） */
export type SharedSecurityConfig = {
  /** 全员离家后是否自动切换为 armed_away（外出布防） */
  autoArmOnEveryoneLeft?: boolean
  /** 全员离家且当前未布防时，是否升级为 armed_away（比 autoArm 更保守） */
  autoUpgradeToAwayOnEveryoneLeft?: boolean
  /** 首位家人回家后是否自动撤防（仅适用于配置了人脸识别/门禁等可区分"家人"的场景） */
  autoDisarmOnFirstHome?: boolean
  /** 自动布撤防是否仅在已配置的人员（presencePersons）全部满足时触发；避免陌生人误判 */
  requireConfiguredPersons?: boolean
  /** 是否融合毫米波人体存在传感器做在场判定（避免仅靠 door/window 接触式传感器漏报） */
  mmWaveFusePresence?: boolean
  /** 切换到 armed_away 时是否同时联动开启离家场景 */
  linkAwaySimOnArmAway?: boolean
  /** 安防布防模式变更时是否联动切换家庭模式（见 home/security-map resolveHomeModeLinkForSecurityChange） */
  linkHomeModeOnSecurityChange?: boolean
  /** 在场人员配置列表（含 ID、姓名、关联 person/tracker 实体）；自动布撤防用 */
  presencePersons?: Array<{ id: string; name: string; entityIds: string[] }>
  [key: string]: unknown
}

/** HA 连接器分区（FE 可见字段） */
export type SharedHaConnectorConfig = {
  syncOnlyEnabledEntities?: boolean
  reconnectBaseMs?: number
  maxReconnectDelayMs?: number
  wsPingIntervalMs?: number
  wsPongTimeoutMs?: number
  wsHeartbeatMaxMisses?: number
  [key: string]: unknown
}

/** 外部集成（非密钥字段；密钥仍仅后端） */
export type SharedExternalConfig = {
  ttsMediaPlayerId?: string
  ttsMediaPlayerIds?: string[]
  weatherFallbackEntityId?: string
  weatherAlertEnabled?: boolean
  calendarUrl?: string
  [key: string]: unknown
}

/** 语音分区（与后端 voice 对齐的常用字段；告警规则细节见 voice-alert） */
export type SharedVoiceConfig = {
  sttMode?: string
  language?: string
  sttEntityId?: string
  useHaConversation?: boolean
  agentFallback?: boolean
  dailyAdvisorSpeak?: boolean
  dailyAdvisorSpeakHour?: number
  dailyAdvisorTtsDaytime?: string
  dailyAdvisorTtsEvening?: string
  interactionMode?: string
  wakeWordEnabled?: boolean
  wakeWords?: string[]
  continuousConversation?: boolean
  ttsEnabled?: boolean
  ttsOutputMode?: string
  /** 服务端 TTS 引擎：edge（微软神经音色）| openai（OpenAI 兼容 /audio/speech） */
  ttsEngine?: string
  /** 神经音色名，如 zh-CN-XiaoxiaoNeural / alloy */
  ttsVoice?: string
  /** 语速，形如 +10% / -5% */
  ttsRate?: string
  /** 音调，形如 +2Hz / -2Hz（OpenAI 引擎忽略） */
  ttsPitch?: string
  /** OpenAI 兼容接入点（留空走官方） */
  ttsApiBase?: string
  /** OpenAI 兼容密钥（后端脱敏，前端只回传占位符） */
  ttsApiKey?: string
  /** OpenAI 兼容模型名，如 tts-1 */
  ttsModel?: string
  ttsAlerts?: Record<string, unknown>
  ttsAlertTemplates?: Record<string, unknown>
  customTtsAlerts?: unknown[]
  entityTtsAlerts?: unknown[]
  [key: string]: unknown
}

/** other 分区常用字段 */
export type SharedOtherConfig = {
  advisorTipActions?: Record<string, { type?: string; id?: string }>
  speakCooldownMin?: number
  tipCooldownHours?: number
  [key: string]: unknown
}

/**
 * 已下沉到 shared 的分区集合；SystemConfig / 诊断页应优先引用此处类型。
 */
export type SharedAppConfigSections = {
  notification?: Partial<SharedNotificationConfig>
  stateStore?: Partial<SharedStateStoreConfig>
  wsPush?: Partial<SharedWsPushConfig>
  commandProxy?: Partial<SharedCommandProxyConfig>
  homeMode?: Partial<SharedHomeModeConfig>
  energy?: Partial<SharedEnergyConfig>
  iaq?: Partial<SharedIaqConfig>
  pricing?: Partial<SharedPricingConfig>
  circadian?: Partial<SharedCircadianConfig>
  water?: Partial<SharedWaterConfig>
  webrtc?: Partial<SharedWebrtcConfig>
  frontend?: SharedFrontendConfig
  ui?: SharedUiConfig
  screensaver?: SharedScreensaverConfig
  envSensorMap?: SharedEnvSensorMap
  ops?: SharedOpsConfig
  security?: SharedSecurityConfig
  haConnector?: SharedHaConnectorConfig
  external?: SharedExternalConfig
  voice?: SharedVoiceConfig
  other?: SharedOtherConfig
}
