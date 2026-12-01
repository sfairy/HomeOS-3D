/**
 * 本文件由 2 个模块合并而成（台账见 docs/analysis/refactor/report.md）。
 *
 * 合并依据：index.ts 对 model.ts 做了完整转发（具名清单逐项覆盖 / export*），合并后公共导出面完全不变，只是去掉一层 barrel 转发。原文件：
 *   - index.ts
 *   - model.ts
 */

/* ===== 以下来自 index.ts ===== */
/** `setup` 域的公开面：由根 barrel（`src/index.ts`）转发，调用方仍可只 import `@homeos/shared`。 */

/* ===== 以下来自 model.ts ===== */
/**
 * `setup` 域的实现：初次设置向导用到的配置归一与缺口检查。
 *
 * 这些模块只被同目录 `index.ts` 一起转出（唯一消费者），合成一处后 `index.ts`
 * 仍是唯一公开面，调用方写法不变。
 */

/* ------------------------------------------------------------------
 * account-binding-categories-util
 * ------------------------------------------------------------------ */

/** - 维护 source key → 简短中文标签（电网 / 燃气 / 水务 / 电信 / 联通）； */

/** 底栏项最小接口（绑定缺口 / 账户类别推断） */
export interface DashboardFooterItemLike {
  enabled?: boolean
  kind?: string
  primaryField?: string
  source?: string
}

/**
 * 生活账户绑定类别 → 简短中文标签映射（电网/燃气/水务/电信/联通），供设置页展示与缺口提示使用。
 */
export const ACCOUNT_BINDING_SOURCE_LABELS: Record<string, string> = {
  grid: '电网',
  gas: '燃气',
  water: '水务',
  ct: '电信',
  cu: '联通',
}

/**
 * 通信运营商账户类别（ct=中国电信、cu=中国联通），与账单解析模块共用分类。
 */
export const COMM_ACCOUNT_BINDING_CATEGORIES = ['ct', 'cu'] as const

/**
 * 能源与公用事业账户类别（grid=电网、gas=燃气、water=水务），供首装健康检查缺口统计使用。
 */
export const ENERGY_ACCOUNT_BINDING_CATEGORIES = ['grid', 'gas', 'water'] as const

const COMM_ACCOUNT_BINDING_SET = new Set<string>(COMM_ACCOUNT_BINDING_CATEGORIES)

/**
 * 判断账户类别字符串是否属于通信运营商（ct / cu）。
 *
 * @param cat 待判断类别字符串
 * @returns cat ∈ COMM_ACCOUNT_BINDING_CATEGORIES 时 true；否则 false（大小写敏感）
 */
export function isCommAccountBindingCategory(cat: string): boolean {
  return COMM_ACCOUNT_BINDING_SET.has(cat)
}

/** 账户绑定缺口 / 深链 → 生活账户 */
export function resolveAccountBindingSettingsRoute(_cat: string): string {
  return '/settings?tab=life-accounts'
}

/** 底栏中启用且使用账户绑定的 source 集合 */
export function collectFooterAccountSources(items: DashboardFooterItemLike[] | null | undefined): string[] {
  const set = new Set<string>()
  for (const it of items || []) {
    if (it.enabled && it.kind !== 'entity' && String(it.primaryField || '').trim() && it.source) {
      set.add(String(it.source))
    }
  }
  return [...set]
}

/** 完整性检查：能源 Widget 默认电网 + 底栏引用的账户类别 */
export function collectRequiredAccountBindingCategories(
  footerItems: DashboardFooterItemLike[] | null | undefined,
): string[] {
  const set = new Set<string>(['grid'])
  for (const src of collectFooterAccountSources(footerItems)) set.add(src)
  return [...set]
}

/**
 * 格式化账户类别为中文展示标签（未命中映射表时原样返回 cat）。
 *
 * @param cat 账户类别键，如 grid / gas / water / ct / cu
 * @returns 对应中文标签，如 "电网" / "燃气"；未知键直接返回原值
 */
export function formatAccountBindingLabel(cat: string): string {
  return ACCOUNT_BINDING_SOURCE_LABELS[cat] || cat
}

/* ------------------------------------------------------------------
 * bindings-gaps-util
 * ------------------------------------------------------------------ */

/** - 汇总各类绑定缺口项（天气 / 摄像头 / 门铃 / 危险传感器 / 燃气与漏水关阀 / */
/** 绑定缺口项（集成绑定 / 能源与环境 / 首装健康检查） */
export interface BindingGapItem {
  id: string
  label: string
  route: string
  severity: 'warn' | 'info'
}

/** 集成绑定页子域；external 表示跳转到其他设置页 */
export type BindingGapSection = 'weather' | 'cameras' | 'security' | 'external'

/** 按缺口 id 解析归属子域（不改检测语义，仅供展示过滤） */
export function resolveBindingGapSection(gapId: string): BindingGapSection {
  const id = String(gapId || '').trim()
  if (id === 'weather') return 'weather'
  if (id === 'cameras') return 'cameras'
  if (id === 'env' || id.startsWith('energy-')) return 'external'
  if (id === 'doorbell' || id === 'hazard' || id.startsWith('hazard-')) {
    return 'security'
  }
  return 'external'
}

/** 过滤某子域缺口；section=overview 返回全量 */
export function filterBindingGapsBySection(
  gaps: BindingGapItem[],
  section: BindingGapSection | 'overview',
): BindingGapItem[] {
  if (section === 'overview') return [...gaps]
  return gaps.filter((g) => resolveBindingGapSection(g.id) === section)
}

/**
 * 首装绑定缺口收集的最小输入形状（含 HA 配置 / 环境映射 / 底栏 / 能源 / 扫地机 等字段；全部可选以便前端按需注入）。
 */
export interface CollectBindingGapsInput {
  haConfig?: Record<string, unknown>
  statsSensors?: StatsSensorsLike
  envSensorMap?: Record<string, unknown>
  dashboardFooterItems?: Array<{
    enabled?: boolean
    kind?: string
    primaryField?: string
    source?: string
  }>
  requiredAccountCategories?: string[]
  hasEnergyConfig?: (cat: string) => boolean
  formatEnergyLabel?: (cat: string) => string
}

/**
 * 检测当前配置下的各类首装绑定缺口（天气/摄像头/门铃/危险传感器/关阀/环境房间/紧急场景/能源账户）。
 *
 * @param input 检测输入（haConfig + statsSensors + envSensorMap + dashboardFooterItems 等）
 * @returns BindingGapItem 数组，按检测顺序排列；无缺口返回空数组
 */
export function collectBindingGaps(input: CollectBindingGapsInput): BindingGapItem[] {
  const gaps: BindingGapItem[] = []
  const hc = input.haConfig || {}
  const stats = input.statsSensors || {}
  const pick = (k: string) => String(hc[k] ?? '').trim()
  const formatEnergyLabel = input.formatEnergyLabel || formatAccountBindingLabel
  const checkEnergy = input.hasEnergyConfig || ((cat: string) => hasEnergyConfig(cat, stats))

  if (!pick('weatherEntityId')) {
    gaps.push({
      id: 'weather',
      label: '天气实体',
      route: '/settings?tab=bindings&section=weather',
      severity: 'warn',
    })
  }

  const categories =
    input.requiredAccountCategories ?? collectRequiredAccountBindingCategories(input.dashboardFooterItems)

  for (const cat of categories) {
    if (!checkEnergy(cat)) {
      gaps.push({
        id: `energy-${cat}`,
        label: `${formatEnergyLabel(cat)}账户`,
        route: resolveAccountBindingSettingsRoute(cat),
        severity: 'info',
      })
    }
  }

  // 摄像头绑定项为 `{entityId, go2rtcUrl?}`：只填 go2rtc 局域网地址也算已绑定。
  const cameras = Array.isArray(hc.securityCameras) ? hc.securityCameras : []
  const hasCameraBinding = cameras.some((cam) => {
    const binding = cam as { entityId?: string; go2rtcUrl?: string } | null
    return !!(String(binding?.entityId || '').trim() || String(binding?.go2rtcUrl || '').trim())
  })
  if (!hasCameraBinding && !pick('securityCamera')) {
    gaps.push({
      id: 'cameras',
      label: '安防摄像头',
      route: '/settings?tab=bindings&section=cameras',
      severity: 'info',
    })
  }

  const doorbells = Array.isArray(hc.doorbells) ? hc.doorbells : []
  const hasDoorbell = doorbells.some((d: { triggerEntityId?: string }) => String(d?.triggerEntityId || '').trim())
  if (!hasDoorbell) {
    gaps.push({
      id: 'doorbell',
      label: '门铃触发实体',
      route: '/settings?tab=bindings&section=security',
      severity: 'warn',
    })
  }

  if (!hasAnyHazardSensorBinding(hc)) {
    gaps.push({
      id: 'hazard',
      label: '危险传感器（烟/气/水浸）',
      route: '/settings?tab=bindings&section=security',
      severity: 'warn',
    })
  }

  const hasSmokeOrGas =
    parseHazardEntityIdList(hc, 'hazardSmokeEntityIds').length > 0 ||
    parseHazardEntityIdList(hc, 'hazardGasEntityIds').length > 0
  const hasLeak = parseHazardEntityIdList(hc, 'hazardLeakEntityIds').length > 0
  if (hasSmokeOrGas && !pick('hazardGasValveEntityId')) {
    gaps.push({
      id: 'hazard-gas-valve',
      label: '燃气紧急关阀实体',
      route: '/settings?tab=bindings&section=security',
      severity: 'info',
    })
  }
  if (hasLeak && !pick('hazardWaterValveEntityId')) {
    gaps.push({
      id: 'hazard-water-valve',
      label: '漏水紧急关阀实体',
      route: '/settings?tab=bindings&section=security',
      severity: 'info',
    })
  }

  if (detectHazardBindingConflicts(hc).length) {
    gaps.push({
      id: 'hazard-conflict',
      label: '危险传感器绑定冲突',
      route: '/settings?tab=bindings&section=security',
      severity: 'warn',
    })
  }

  const envMap = input.envSensorMap || {}
  const envRooms = Object.values(envMap).filter((e) => {
    const row = e as { _hidden?: boolean; temperature?: string; humidity?: string }
    return row && !row._hidden && (String(row.temperature || '').trim() || String(row.humidity || '').trim())
  }).length
  if (envRooms < 1) {
    gaps.push({
      id: 'env',
      label: '环境传感器房间',
      route: '/settings?tab=env-health',
      severity: 'info',
    })
  }

  if (!pick('hazardEmergencySceneId') && hasAnyHazardSensorBinding(hc)) {
    gaps.push({
      id: 'hazard-scene',
      label: '紧急场景 ID',
      route: '/settings?tab=bindings&section=security',
      severity: 'info',
    })
  }

  return gaps
}

/* ------------------------------------------------------------------
 * energy-config-util
 * ------------------------------------------------------------------ */

/** - 定义能源源配置结构（EnergySourceConfig）与 statsSensors 形状（StatsSensorsLike）； */
/** 能源绑定辅助函数使用的结构形状（避免 Record 索引签名摩擦）。 */
export type StatsSensorsLike = {
  energySources?: unknown
}

/**
 * 单个能源类别的绑定配置（convention / entity / multi 三种模式，与前端表单字段一一对应）。
 * convention：户号（单值或多账户条目数组）；entity：单 entityId 或 accountEntities 数组；multi：多账户（entityId + entityMap）。
 */
export type EnergySourceConfig = {
  mode: 'convention' | 'entity' | 'multi'
  account?: string
  /** convention 多账户条目（与前端 accountEntries 对齐） */
  accountEntries?: Array<{ number?: string; label?: string }>
  entityId?: string
  entityMap?: Record<string, string>
  accountEntities?: Array<{ entityId?: string; label?: string }>
  multiAccounts?: Array<{ entityId?: string; label?: string; entityMap?: Record<string, string> }>
}

function createDefaultEnergySource(): EnergySourceConfig {
  return { mode: 'convention', account: '', entityId: '', entityMap: {} }
}

/**
 * 从户号字符串（可能逗号拼接多个）中取第一个非空户号，供「多账户逗号分隔」的表单使用。
 *
 * @param raw 户号原始字符串（可 null/undefined）
 * @returns 第一个户号 trim 后字符串；空/非法返回空串
 */
export function getFirstAccount(raw: string | null | undefined) {
  return raw ? String(raw).split(',')[0].trim() : ''
}

function firstConfiguredAccountNumber(cfg: EnergySourceConfig): string {
  const fromEntries = (cfg.accountEntries || []).map((e) => String(e?.number || '').trim()).find(Boolean)
  if (fromEntries) return fromEntries
  return getFirstAccount(cfg.account)
}

/** 从 statsSensors.energySources 解析类别配置（setup 最小契约） */
export function normalizeEnergySource(
  statsSensors: StatsSensorsLike | null | undefined,
  cat: string,
): EnergySourceConfig {
  const stats = statsSensors || {}
  const raw = (stats.energySources as Record<string, Record<string, unknown> | undefined> | undefined)?.[cat]
  const base: Record<string, unknown> = { ...createDefaultEnergySource(), ...(raw || {}) }
  if (base.mode === 'convention') {
    return { ...base, account: String(base.account ?? '').trim() } as EnergySourceConfig
  }
  return base as EnergySourceConfig
}

/** 类别是否已配置（convention / entity / multi 三模式） */
export function hasEnergyConfig(cat: string, statsSensors: StatsSensorsLike | null | undefined) {
  const cfg = normalizeEnergySource(statsSensors, cat)
  if (cfg.mode === 'convention') return !!firstConfiguredAccountNumber(cfg)
  if (cfg.mode === 'entity') {
    const rows = cfg.accountEntities
    if (Array.isArray(rows) && rows.some((r) => String(r?.entityId || '').trim())) return true
    return !!String(cfg.entityId || '').trim()
  }
  if (cfg.mode === 'multi') {
    const rows = cfg.multiAccounts
    if (Array.isArray(rows)) {
      const hasRow = rows.some((r) => {
        if (String(r?.entityId || '').trim()) return true
        return Object.values(r?.entityMap || {}).some((v) => String(v || '').trim())
      })
      if (hasRow) return true
    }
    return Object.values(cfg.entityMap || {}).some((v) => String(v || '').trim())
  }
  return false
}

/* ------------------------------------------------------------------
 * hazard-config-util
 * ------------------------------------------------------------------ */

/** - 解析 haConfig 中复数数组形式的危险传感器实体 ID（hazardSmokeEntityIds 等）； */

/** 危险传感器实体 ID 解析（仅复数数组字段） */

/**
 * 危险传感器类别字面量联合：smoke（烟感）/ gas（燃气）/ leak（水浸）。
 * 与 hazardSmokeEntityIds / hazardGasEntityIds / hazardLeakEntityIds 三个复数数组字段一一对应。
 */
export type HazardSensorKind = 'smoke' | 'gas' | 'leak'

/**
 * 三类危险传感器的绑定汇总结果（entityId 字符串数组）。
 * 由 collectHazardBindingSummary 从 haConfig 复数数组字段解析得到，用于绑定展示与后续冲突检测。
 */
export interface HazardBindingSummary {
  smoke: string[]
  gas: string[]
  leak: string[] /** 水浸实体 ID 列表 */
}

const HAZARD_BINDING_FIELDS: Array<{ kind: HazardSensorKind; plural: string }> = [
  { kind: 'smoke', plural: 'hazardSmokeEntityIds' },
  { kind: 'gas', plural: 'hazardGasEntityIds' },
  { kind: 'leak', plural: 'hazardLeakEntityIds' },
]

/**
 * 从 haConfig 中解析指定复数数组字段（如 hazardSmokeEntityIds）为去空 trim 后的 entityId 列表。
 *
 * @param haConfig  HA 配置 Record（可 null/undefined，安全兜底）
 * @param pluralKey 字段名（须为复数数组键）
 * @returns entityId 字符串数组；raw 不是数组或空时返回空数组
 */
export function parseHazardEntityIdList(
  haConfig: Record<string, unknown> | null | undefined,
  pluralKey: string,
): string[] {
  const ha = haConfig || {}
  const raw = ha[pluralKey]
  if (!Array.isArray(raw)) return []
  return raw.map((item) => String(item ?? '').trim()).filter(Boolean)
}

/**
 * 汇总 haConfig 中三类危险传感器的绑定实体（烟/燃气/水浸），返回 HazardBindingSummary 结构便于后续分类处理。
 *
 * @param haConfig HA 配置 Record（可 null/undefined，返回空集合）
 * @returns 三类数组的汇总；任何一类未绑定时对应字段为空数组
 */
export function collectHazardBindingSummary(
  haConfig: Record<string, unknown> | null | undefined,
): HazardBindingSummary {
  const summary: HazardBindingSummary = { smoke: [], gas: [], leak: [] }
  for (const field of HAZARD_BINDING_FIELDS) {
    summary[field.kind] = parseHazardEntityIdList(haConfig, field.plural)
  }
  return summary
}

/**
 * 构建 entityId → 绑定类别（烟/燃气/水浸）的快速查找 Map；用于告警事件推送时根据触发实体 ID 定位传感器种类。
 *
 * @param haConfig HA 配置 Record（可 null/undefined）
 * @returns Map<string, HazardSensorKind>；若某实体绑到多类别，写入顺序以后者（smoke < gas < leak）覆盖
 */
export function buildHazardBindingMap(
  haConfig: Record<string, unknown> | null | undefined,
): Map<string, HazardSensorKind> {
  const map = new Map<string, HazardSensorKind>()
  const summary = collectHazardBindingSummary(haConfig)
  for (const id of summary.smoke) map.set(id, 'smoke')
  for (const id of summary.gas) map.set(id, 'gas')
  for (const id of summary.leak) map.set(id, 'leak')
  return map
}

/**
 * 判断 HA 配置中是否已绑定任一危险传感器（三类中至少存在 1 条实体）。
 *
 * @param haConfig HA 配置 Record
 * @returns 任一类非空返回 true；全部空或 null 配置返回 false
 */
export function hasAnyHazardSensorBinding(haConfig: Record<string, unknown> | null | undefined): boolean {
  const summary = collectHazardBindingSummary(haConfig)
  return summary.smoke.length > 0 || summary.gas.length > 0 || summary.leak.length > 0
}

/**
 * 将危险传感器绑定汇总格式化为一行中文摘要（如「烟感 3、燃气 2」），用于设置页头部概览。
 *
 * @param haConfig HA 配置 Record
 * @returns 拼接后的中文摘要串；完全未绑定时返回空字符串
 */
export function formatHazardBindingSummaryText(haConfig: Record<string, unknown> | null | undefined): string {
  const summary = collectHazardBindingSummary(haConfig)
  const parts: string[] = []
  if (summary.smoke.length) parts.push(`烟感 ${summary.smoke.length}`)
  if (summary.gas.length) parts.push(`燃气 ${summary.gas.length}`)
  if (summary.leak.length) parts.push(`水浸 ${summary.leak.length}`)
  return parts.join('、')
}

/**
 * 根据安防告警事件参数构造中文告警消息文本（含类型分支 + 联动失败说明拼接）。
 *
 * @param data.friendlyName  传感器友好名（缺省用 entityId → 再兜底「传感器」）
 * @param data.entityId      触发实体 ID（兜底展示名与外部日志关联）
 * @param data.zoneNames     区域名（通用分支括号附加）
 * @param data.message       自定义消息（type 缺省时优先使用）
 * @param data.type          告警类型：smoke / gas_leak / water_leak / 其他
 * @param data.actionFailures 联动动作失败列表（关阀/排风 等 humanize 后追加括号）
 * @returns 完整中文消息字符串；至少包含「传感器触发告警」级别文本
 */
export function formatSecurityAlarmMessage(data: {
  friendlyName?: string
  entityId?: string
  zoneNames?: string
  message?: string
  type?: string
  actionFailures?: string[]
}): string {
  const name = data.friendlyName || data.entityId || '传感器'
  let base: string
  if (data.type === 'smoke') base = `烟雾告警：${name} 检测到烟雾，请立即检查`
  else if (data.type === 'gas_leak') base = `燃气泄漏：${name} 触发告警，请立即通风并检查燃气阀`
  else if (data.type === 'water_leak') base = `漏水告警：${name} 检测到漏水，水阀已尝试自动关闭`
  else if (data.message) base = data.message
  else {
    const zone = data.zoneNames ? ` (${data.zoneNames})` : ''
    base = `${name} 触发告警${zone}`
  }
  if (data.actionFailures?.length) {
    base += `（联动失败：${data.actionFailures.join('、')}）`
  }
  return base
}

/**
 * 同一实体被绑定到多个危险传感器类别的冲突条目（配置错误）。
 * 例如某 entityId 同时出现在 smoke 与 gas 数组中，会被本结构记录供设置页标红。
 */
export interface HazardBindingConflict {
  entityId: string /** 冲突的实体 ID */
  kinds: HazardSensorKind[] /** 该实体被重复绑定到的传感器类别（长度 ≥2） */
}

/**
 * 检测 haConfig 中同一实体 ID 被绑定到多个危险传感器类别的配置冲突（如同时是烟感又当燃气）。
 *
 * @param haConfig HA 配置 Record
 * @returns 冲突条目数组；无冲突返回空（绑定缺口工具据此写入 hazard-conflict gap）
 */
export function detectHazardBindingConflicts(
  haConfig: Record<string, unknown> | null | undefined,
): HazardBindingConflict[] {
  const summary = collectHazardBindingSummary(haConfig)
  const kindByEntity = new Map<string, HazardSensorKind[]>()
  for (const kind of ['smoke', 'gas', 'leak'] as HazardSensorKind[]) {
    for (const id of summary[kind]) {
      const list = kindByEntity.get(id) || []
      list.push(kind)
      kindByEntity.set(id, list)
    }
  }
  const conflicts: HazardBindingConflict[] = []
  for (const [entityId, kinds] of kindByEntity) {
    if (kinds.length > 1) conflicts.push({ entityId, kinds })
  }
  return conflicts
}

/**
 * 收集安防页需实时订阅的 HA 实体 ID（三类危险传感器 + 燃气/水阀 + 排风风扇，去重）。
 *
 * @param haConfig HA 配置 Record
 * @returns 去重后的 entityId 字符串数组；可直接作为后端 WS 网关或 HTTP 接口的订阅集合
 */
export function collectHazardWatchedEntityIds(haConfig: Record<string, unknown> | null | undefined): string[] {
  const ha = haConfig || {}
  const ids = new Set<string>()
  const summary = collectHazardBindingSummary(ha)
  for (const list of [summary.smoke, summary.gas, summary.leak]) {
    for (const id of list) ids.add(id)
  }
  const gasValve = String(ha.hazardGasValveEntityId ?? '').trim()
  const waterValve = String(ha.hazardWaterValveEntityId ?? '').trim()
  if (gasValve) ids.add(gasValve)
  if (waterValve) ids.add(waterValve)
  const fans = String(ha.hazardExhaustFanEntityIds ?? '')
    .split(/[,;\s]+/)
    .map((s) => s.trim())
    .filter(Boolean)
  for (const fan of fans) ids.add(fan)
  return [...ids]
}

/**
 * 危险传感器告警联动动作类别：close_valve（关闭燃气/水阀）/ open_exhaust（开启排风扇）。
 * 与 HazardActionResult.ok 组合使用，用于报告联动成功/失败明细。
 */
export type HazardActionKind = 'close_valve' | 'open_exhaust'

/**
 * 单次危险传感器联动动作的执行结果（关阀或排风），供 summarizeHazardActionFailures 汇总后附加到告警消息。
 */
export interface HazardActionResult {
  target: string /** 目标实体 ID 或标签（humanize 后展示） */
  action: HazardActionKind /** 联动动作类别：关阀 / 排风 */
  ok: boolean /** 本次调用是否成功；false 时计入失败列表 */
}

/**
 * 汇总联动动作执行结果，返回失败项的人类可读描述列表（target + 动作文案）。
 *
 * @param results 联动动作结果数组（含 ok=true/false 混合）
 * @returns 失败项的中文描述；无失败时返回空数组（可直接拼接到 formatSecurityAlarmMessage.actionFailures）
 */
export function summarizeHazardActionFailures(results: HazardActionResult[]): string[] {
  return results.filter((r) => !r.ok).map((r) => `${r.target}(${r.action === 'close_valve' ? '关阀' : '排风'})`)
}
