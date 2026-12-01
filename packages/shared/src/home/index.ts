/**
 * 本文件由 2 个模块合并而成（台账见 docs/analysis/refactor/report.md）。
 *
 * 合并依据：index.ts 对 model.ts 做了完整转发（具名清单逐项覆盖 / export*），合并后公共导出面完全不变，只是去掉一层 barrel 转发。原文件：
 *   - index.ts
 *   - model.ts
 */

/* ===== 以下来自 index.ts ===== */
/** `home` 域的公开面：由根 barrel（`src/index.ts`）转发，调用方仍可只 import `@homeos/shared`。 */

/* ===== 以下来自 model.ts ===== */
/**
 * `home` 域的实现：家的概念：模式的记录与时间、在场人员、安防地图。
 *
 * 这些模块只被同目录 `index.ts` 一起转出（唯一消费者），合成一处后 `index.ts`
 * 仍是唯一公开面，调用方写法不变。
 */

/* ------------------------------------------------------------------
 * mode-log
 * ------------------------------------------------------------------ */

/** 家庭模式日志标签模块 */

/**
 * 家庭模式触发 / 执行日志 source → 中文标签映射。
 */
export const HOME_MODE_LOG_SOURCE_LABELS: Record<string, string> = {
  manual: '手动', // 用户手动切换
  trigger: '触发器', // 触发器规则命中
  calendar: '日历', // 日历事件驱动
  deactivate: '停用', // 模式被停用
  security: '安防', // 安防联动
  weather_linkage: '天气联动',
  energy_linkage: '能源联动',
  advisor: '智能顾问',
  agent: '智能管家',
  presence: '人员', // 人员状态变化
  voice: '语音', // 语音指令
  automation: '自动化', // 自动化触发
  entity: '实体变化', // 实体状态变化
  everyone_left: '全员离家', // 全员离家自动切换
  time: '定时', // 定时计划
  auto_settle: '自动回落', // 过渡模式到期（设备保持现状）
}

/**
 * 家庭模式触发 reason → 中文标签映射（部分后端仍写英文 key）。
 */
export const HOME_MODE_LOG_REASON_LABELS: Record<string, string> = {
  automation: '自动化触发',
  manual: '手动切换',
  voice: '语音指令',
  agent: '智能管家',
  trigger: '触发器',
  calendar: '日历事件',
  security: '安防联动',
  weather_linkage: '天气联动',
  energy_linkage: '能源联动',
  advisor: '智能顾问',
  presence: '人员状态',
  entity: '实体变化',
  everyone_left: '全员离家',
  time: '定时计划',
}

/**
 * 获取 source 的中文标签。
 *
 * @param source 日志 source key（如 "manual" / "trigger"）
 * @returns 中文标签；空值返回 "—"，未知 key 返回 "其他"
 */
export function homeModeLogSourceLabel(source: string | null | undefined): string {
  if (!source) return '—'
  return HOME_MODE_LOG_SOURCE_LABELS[source] ?? '其他'
}

/**
 * 获取 reason 的中文标签。
 *
 * @param reason 日志 reason key（英文）
 * @returns 中文标签；空值返回 "—"
 *
 * 策略：
 *  1. 命中映射表 → 返回表中的中文标签；
 *  2. 未命中 → 将下划线替换为空格后返回。
 */
export function homeModeLogReasonLabel(reason: string | null | undefined): string {
  const raw = String(reason || '').trim()
  if (!raw) return '—'
  if (HOME_MODE_LOG_REASON_LABELS[raw]) return HOME_MODE_LOG_REASON_LABELS[raw]
  // 未命中的英文 key 兜底：下划线转空格
  return raw.replace(/_/g, ' ')
}

/** 触发日志聚合结果（前后端分析轨统一口径） */
export interface HomeModeTriggerLogAnalytics {
  sourceBuckets: Array<{ key: string; count: number }>
  dayBuckets: Array<{ date: string; count: number }>
  ok: number
  fail: number
  total: number
}

/** 在（已过滤）日志集合上做聚合 */
export function aggregateHomeModeTriggerLogs(
  logs: Array<{ source?: string | null; success?: boolean | null; executedAt?: string | null }>,
): HomeModeTriggerLogAnalytics {
  const bySource = new Map<string, number>()
  const byDay = new Map<string, number>()
  let ok = 0
  let fail = 0
  for (const row of logs) {
    const sourceKey = String(row.source || 'manual')
    bySource.set(sourceKey, (bySource.get(sourceKey) || 0) + 1)
    if (row.success === false) fail += 1
    else ok += 1
    const day = String(row.executedAt || '').slice(0, 10)
    if (day) byDay.set(day, (byDay.get(day) || 0) + 1)
  }
  const sourceBuckets = [...bySource.entries()]
    .map(([key, count]) => ({ key, count }))
    .sort((a, b) => b.count - a.count)
  const dayBuckets = [...byDay.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([date, count]) => ({ date, count }))
  return { sourceBuckets, dayBuckets, ok, fail, total: logs.length }
}

/* ------------------------------------------------------------------
 * mode-time-util
 * ------------------------------------------------------------------ */

/** 家庭模式定时触发器时间工具模块 */

export function normalizeHomeModeTimeAt(raw: string | undefined | null): string | null {
  const s = String(raw || '').trim()
  const m = /^(\d{1,2}):(\d{1,2})$/.exec(s)
  // 格式不匹配直接拒绝
  if (!m) return null
  const h = Number(m[1])
  const min = Number(m[2])
  // 边界校验：小时 0-23，分钟 0-59
  if (!Number.isFinite(h) || !Number.isFinite(min) || h < 0 || h > 23 || min < 0 || min > 59) {
    return null
  }
  return `${String(h).padStart(2, '0')}:${String(min).padStart(2, '0')}`
}

/**
 * 从 Date 对象生成分钟级时间 key。
 *
 * @param date 任意 Date 对象
 * @returns "HH:mm" 格式字符串（如 "09:30"）
 *
 * 调用场景：定时触发器每分钟轮询时，用当前时间生成的 key 匹配规则配置。
 */
export function homeModeMinuteKey(date: Date, timeZone?: string): string {
  if (!timeZone) {
    return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
  }
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date)
  const h = parts.find((p) => p.type === 'hour')?.value ?? '00'
  const m = parts.find((p) => p.type === 'minute')?.value ?? '00'
  return `${h.padStart(2, '0')}:${m.padStart(2, '0')}`
}

/* ------------------------------------------------------------------
 * mode-trigger-log
 * ------------------------------------------------------------------ */

/** 家庭模式触发日志条目类型（前后端契约）。 */

/**
 * 家庭模式触发来源枚举。
 * 与 HOME_MODE_LOG_SOURCE_LABELS 一一对应：
 *  - manual / voice / agent：用户侧主动触发
 *  - trigger / automation / time / calendar：规则类触发
 *  - security / weather_linkage / energy_linkage：跨模块联动
 *  - advisor：智能顾问建议触发
 *  - presence / everyone_left / entity：基于实体状态判定
 *  - deactivate：模式被停用（非典型"切换"语义）
 */
export type HomeModeTriggerLogSource =
  | 'manual'
  | 'trigger'
  | 'calendar'
  | 'deactivate'
  | 'security'
  | 'energy_linkage'
  | 'weather_linkage'
  | 'advisor'
  | 'agent'
  | 'presence'
  | 'voice'
  | 'automation'
  | 'entity'
  | 'everyone_left'
  | 'time'
  | 'auto_settle'

/**
 * 单条家庭模式触发日志（后端落库 / 前端展示统一形态）。
 */
export interface HomeModeTriggerLogEntry {
  /** 日志主键（后端生成，前端仅用于防重） */
  id: string
  /** 被触发的家庭模式 ID */
  modeId: string
  /** 被触发的家庭模式名称（快照，避免模式重命名后历史日志失语义） */
  modeName: string
  /** 触发来源（与 HomeModeTriggerLogSource 对齐） */
  source: HomeModeTriggerLogSource
  /** 触发原因文案 / 英文 key（前端用 HOME_MODE_LOG_REASON_LABELS 渲染） */
  reason: string
  /** 是否执行成功；缺省视为成功 */
  success?: boolean
  /** 执行时间 ISO 字符串（前端按本地时区渲染） */
  executedAt: string
}

/**
 * 前端推荐 / 洞察等宽松输入形态。
 * - 字段全部可选；
 * - source / reason 放宽为 string，允许 API 漂移期消费未登记的来源 key。
 */
export type HomeModeTriggerLogLike = Omit<Partial<HomeModeTriggerLogEntry>, 'source' | 'reason'> & {
  source?: string
  reason?: string
}

/* ------------------------------------------------------------------
 * presence-person-util
 * ------------------------------------------------------------------ */

/** 人员在家判定配置模块（security.presencePersons） */

/**
 * 单个人员的在家判定配置。
 */
export interface PresencePerson {
  /** 人员 ID（缺省时由归一化生成稳定 ID） */
  id: string
  /** 人员显示名（如 "张三"） */
  name: string
  /** 关联实体 ID 列表（任一在家即视为在家） */
  entityIds: string[]
  /** 可选：绑定 HomeOS 用户（用于跨模块联动） */
  userId?: string
}

/**
 * 默认 ID 生成器：基于 name 与首个 entity_id 拼接稳定 key。
 * 用作归一化时的回退，便于跨设备配置去重。
 */
function defaultPresencePersonId(name: string, entityIds: string[]): string {
  return `p_${name.replace(/\s+/g, '_')}_${entityIds[0]?.replace(/\./g, '_') ?? 'x'}`
}

/**
 * 规范化人员配置条目。
 *
 * @param raw 原始配置（来自 security.presencePersons，可为任意结构）
 * @param opts 可选 ID 生成器覆盖（用于测试 / 自定义命名策略）
 * @returns 通过校验的 PresencePerson 数组；非数组或全无效时返回 []
 *
 * 校验规则：
 *  - 非对象 / 非数组 → 返回 []；
 *  - name 与 entityIds 必须同时非空；
 *  - entityIds 会被 trim 并过滤掉空串；
 *  - userId 空串会被丢弃（不写入 undefined）。
 */
export function normalizePresencePersons(
  raw: unknown,
  opts?: { generateId?: (name: string, entityIds: string[]) => string },
): PresencePerson[] {
  if (!Array.isArray(raw)) return []
  const generateId = opts?.generateId ?? defaultPresencePersonId
  const result: PresencePerson[] = []
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const o = item as Record<string, unknown>
    const name = String(o.name ?? '').trim()
    const entityIds = Array.isArray(o.entityIds) ? o.entityIds.map((id) => String(id).trim()).filter(Boolean) : []
    if (!name || entityIds.length === 0) continue
    let id = String(o.id ?? '').trim()
    if (!id) id = generateId(name, entityIds)
    const userId = String(o.userId ?? '').trim() || undefined
    result.push({ id, name, entityIds, ...(userId ? { userId } : {}) })
  }
  return result
}

/**
 * 从 security 配置分区读取人员列表（语法糖）。
 *
 * @param security 系统配置中的 security 子对象
 * @returns 归一化后的 PresencePerson 数组
 */
export function getPresencePersonsFromSecurity(security: { presencePersons?: unknown } = {}): PresencePerson[] {
  return normalizePresencePersons(security.presencePersons)
}

/**
 * 聚合所有人员的追踪实体 ID（去重）。
 *
 * @param persons 已归一化的人员列表
 * @returns 去重后的 entity_id 数组（用于批量订阅 / 状态查询）
 */
export function collectPresenceEntityIds(persons: PresencePerson[]): string[] {
  const set = new Set<string>()
  for (const person of persons) {
    for (const id of person.entityIds) set.add(id)
  }
  return [...set]
}

/**
 * 计算指定人员当前是否在家。
 * @param person            人员对象（仅需 entityIds）
 * @param entityAtHome      实体在家状态查询回调（返回 undefined 视为无数据）
 * @returns 任一关联实体在家即视为在家；无关联实体或全部未知视为不在家
 */
export function computePersonAtHome(
  person: { entityIds?: string[] },
  entityAtHome: (entityId: string) => boolean | undefined,
): boolean {
  const ids = Array.isArray(person?.entityIds) ? person.entityIds.filter(Boolean) : []
  if (!ids.length) return false
  return ids.some((id) => entityAtHome(id) === true)
}

/* ------------------------------------------------------------------
 * security-map
 * ------------------------------------------------------------------ */

/** 家庭模式 ↔ 安防布防 名称 / 对照模块（前后端共用） */

/**
 * HA alarm_control_panel 布防模式枚举。
 *  - disarmed：撤防（含在家 / 外出 / 夜间之外的"无防护"状态）
 *  - armed_home：居家布防（仅外围告警）
 *  - armed_away：外出布防（全区域告警）
 *  - armed_night：夜间布防（仅外围 + 全区域，忽略纯室内）
 */
export type SecurityArmingMode = 'disarmed' | 'armed_home' | 'armed_away' | 'armed_night'

/**
 * 安防区域类型。
 *  - perimeter：外围（门窗 / 阳台）
 *  - interior：室内（动静 / 摄像头）
 *  - all：全区域（参与所有布防模式）
 */
export type SecurityZoneType = 'perimeter' | 'interior' | 'all'

/**
 * 全部布防模式（顺序用于设置页渲染与白名单校验）。
 * 注意 disarmed 排在末位，避免新建模式时默认命中撤防。
 */
export const SECURITY_ARMING_MODES: readonly SecurityArmingMode[] = [
  'armed_home',
  'armed_away',
  'armed_night',
  'disarmed',
] as const

/**
 * 区域是否参与当前布防模式的传感器告警。
 *
 * @param mode     当前布防模式
 * @param zoneType 区域类型；缺省视为 'all'
 * @returns true 表示该区域在当前模式下触发告警
 *
 * 规则：
 *  - disarmed：一律不告警；
 *  - armed_away：所有区域告警；
 *  - armed_home / armed_night：仅外围与全区域告警，忽略纯室内（允许起夜 / 室内活动）；
 *  - 未知模式默认告警（保守策略，避免漏告）。
 */
export function shouldZoneAlarmInMode(
  mode: SecurityArmingMode | string,
  zoneType: SecurityZoneType | undefined,
): boolean {
  const zt = zoneType || 'all'
  if (mode === 'disarmed') return false
  if (mode === 'armed_away') return true
  // 居家 / 夜间：仅外围与全区域参与，忽略纯室内区（允许起夜 / 室内活动）
  if (mode === 'armed_home' || mode === 'armed_night') {
    return zt !== 'interior'
  }
  return true
}

/**
 * 规范化区域类型：仅接受合法枚举值，其余回退为 'all'。
 *
 * @param raw 原始值（来自配置文件或前端表单）
 * @returns 合法的 SecurityZoneType
 */
export function normalizeZoneType(raw: unknown): SecurityZoneType {
  if (raw === 'perimeter' || raw === 'interior' || raw === 'all') return raw
  return 'all'
}

/**
 * 安防模式 → 匹配家庭模式名称的正则（按优先级用于 find）。
 * 命中顺序：armed_away → armed_night → armed_home → disarmed（详见 inferSecurityModeFromHomeModeName）。
 */
export const SECURITY_TO_HOME_MODE_NAME_PATTERN: Record<SecurityArmingMode, RegExp> = {
  armed_away: /离家|away|外出|度假/i,
  armed_home: /回家|在家|居家|home/i,
  armed_night: /睡眠|夜间|night|晚安/i,
  disarmed: /撤防|disarm/i,
}

/**
 * 布防 ↔ 家庭模式对照表文案（设置页 / 说明书 / 关联配置说明）。
 */
export const HOME_SECURITY_LINK_ROWS: ReadonlyArray<{
  arming: SecurityArmingMode
  armingLabel: string
  homeModeHint: string
}> = [
  { arming: 'armed_home', armingLabel: '居家', homeModeHint: '回家 / 居家 / 在家' },
  { arming: 'armed_away', armingLabel: '离家', homeModeHint: '离家 / 外出 / 度假' },
  { arming: 'armed_night', armingLabel: '夜间', homeModeHint: '睡眠 / 夜间' },
  { arming: 'disarmed', armingLabel: '撤防', homeModeHint: '撤防（留空则退出家庭模式）' },
]

/**
 * 家庭模式名称 → 建议安防模式（回家→居家，离家→外出）。
 *
 * @param name 家庭模式名称
 * @returns 推荐的 SecurityArmingMode；无法识别返回 null
 *
 * 匹配优先级：离家 → 夜间 → 回家 → 撤防。
 * 离家优先于回家，避免"回家度假"等歧义名称误判。
 */
export function inferSecurityModeFromHomeModeName(name: string): SecurityArmingMode | null {
  const n = String(name || '').trim()
  if (!n) return null
  if (/离家|away|外出|度假/i.test(n)) return 'armed_away'
  if (/睡眠|夜间|night|晚安/i.test(n)) return 'armed_night'
  if (/回家|居家|在家|(^|[^a-z])home([^a-z]|$)/i.test(n)) return 'armed_home'
  if (/撤防|disarm/i.test(n)) return 'disarmed'
  return null
}

/**
 * 构造家庭模式的"安防动作"描述（用于触发器动作序列化）。
 *
 * @param mode 目标布防模式
 * @returns 形如 { kind: 'security', entity_id: <mode>, service: 'arm' | 'disarm' } 的动作对象
 */
export function buildHomeModeSecurityAction(mode: SecurityArmingMode) {
  return {
    kind: 'security' as const,
    entity_id: mode,
    domain: 'security',
    service: mode === 'disarmed' ? 'disarm' : 'arm',
  }
}

/**
 * 判断某个 entity_id 是否为安防布防模式值（用于过滤 HA 实体列表中的"伪实体"）。
 *
 * @param id 待判定的 entity_id
 * @returns true 表示该 id 是合法的 SecurityArmingMode
 */
export function isSecurityArmingEntityId(id: string): boolean {
  return (SECURITY_ARMING_MODES as readonly string[]).includes(id)
}

/**
 * 从家庭模式列表中解析安防变更的目标家庭模式。
 *
 * 决策顺序：
 *  1. 显式 linkedId 命中 → activate 该模式；
 *  2. linkedId 非空但未命中且当前为 disarmed → deactivate（退出家庭模式）；
 *  3. allowNameFallback 关闭 → none；
 *  4. disarmed → deactivate；
 *  5. 按名称正则匹配 → activate；
 *  6. 均未命中 → none。
 *
 * disarmed 且无有效 link 时返回 { action: 'deactivate' }
 * （需 allowNameFallback / 总开关开启）。
 *
 * @param input.mode             当前布防模式
 * @param input.linkedId         用户显式绑定的家庭模式 ID（优先级最高）
 * @param input.modes            全部家庭模式列表（用于按名称匹配）
 * @param input.allowNameFallback 是否允许按名称正则匹配；默认 true
 * @returns activate / deactivate / none 三态决策
 */
export function resolveHomeModeLinkForSecurityChange(input: {
  mode: SecurityArmingMode
  linkedId?: string | null
  modes: Array<{ id: string; name: string }>
  /** 是否允许按名称正则匹配；显式 linkedId 始终优先。默认 true */
  allowNameFallback?: boolean
}): { action: 'activate'; modeId: string } | { action: 'deactivate' } | { action: 'none' } {
  const { mode, linkedId, modes, allowNameFallback = true } = input
  const linked = linkedId?.trim()
  if (linked) {
    const target = modes.find((m) => m.id === linked)
    if (target) {
      return { action: 'activate', modeId: target.id }
    }
    // 绑定 id 指向的家庭模式已被删除：继续走名称回退，而不是直接 none。
    // 删除家庭模式时没有任何地方清理 securityModeLinks，留一个死 id 就等于把
    // 「安防 → 家庭模式」整条链路永久静默关掉，界面上却仍显示已绑定。
  }

  if (!allowNameFallback) return { action: 'none' }

  if (mode === 'disarmed') {
    return { action: 'deactivate' }
  }

  const pattern = SECURITY_TO_HOME_MODE_NAME_PATTERN[mode]
  const target = modes.find((m) => pattern.test(m.name))
  if (!target) return { action: 'none' }
  return { action: 'activate', modeId: target.id }
}
