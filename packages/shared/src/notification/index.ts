/**
 * 本文件由 2 个模块合并而成（台账见 docs/analysis/refactor/report.md）。
 *
 * 合并依据：index.ts 对 model.ts 做了完整转发（具名清单逐项覆盖 / export*），合并后公共导出面完全不变，只是去掉一层 barrel 转发。原文件：
 *   - index.ts
 *   - model.ts
 */
import type { AlertLevel } from './alert-level'
export {
  type VoiceAlertRules,
  type CustomTtsAlertRule,
  type EntityTtsAlertRule,
  DEFAULT_VOICE_ALERT_RULES,
  VOICE_ALERT_CATALOG,
  VOICE_ALERT_GROUP_LABELS,
  DEFAULT_DAILY_ADVISOR_TTS_DAYTIME,
  DEFAULT_DAILY_ADVISOR_TTS_EVENING,
  resolveVoiceAlertRules,
  mergeVoiceAlertRules,
  normalizeWakeWords,
  normalizeCustomTtsAlerts,
  normalizeEntityTtsAlerts,
  matchEntityTtsAlert,
  isExactEntityId,
} from './voice-alert'
export {
  type AlertLevel,
  ALERT_LEVELS,
} from './alert-level'

/* ===== 以下来自 index.ts ===== */
/** `notification` 域的公开面：由根 barrel（`src/index.ts`）转发，调用方仍可只 import `@homeos/shared`。 */

/* ===== 以下来自 model.ts ===== */
/**
 * `notification` 域：通知来源归一、免打扰窗口、告警规则形状。
 *
 * `voice-alert.ts` **不并入**：`package.json` 的 `exports` 有
 * `"./notification/voice-alert" -> "./src/notification/voice-alert.ts"`，
 * 它是跨应用子路径契约，改名或合并都要同批改 exports。
 */

/* ==================================================================
 * alert-rule
 * ================================================================== */

/**
 * @file alert-rule.ts
 * @module @homeos/shared/notification
 * @brief 告警规则契约（backend notification/service 与前端收件箱告警规则共用）。
 *
 * 前端以 `AlertRule as InboxAlertRule` 别名引用，字段以后端持久化结构为准。
 */

/** 告警规则定义。绑定实体（可选）、条件表达式、告警级别、投递渠道与冷却时长。 */
export interface AlertRule {
  /** 规则唯一 ID（新建时由后端生成） */
  id?: string
  /** 规则名称 */
  name: string
  /** 关联实体 ID（可空表示全局规则） */
  entityId?: string
  /** 触发条件表达式（原始字符串） */
  condition: string
  /** 告警级别 */
  level: AlertLevel
  /** 通知通道：email / webpush / wecom / tts / in_app / socket */
  channels: string[]
  /** 冷却时间（分钟），同规则在该时长内不重复触发 */
  cooldownMinutes: number
  /** 是否启用 */
  enabled: boolean
  /** 消息模板（支持变量占位） */
  messageTemplate?: string
  /** 外部推送标题（Email / WebPush / 企业微信）；为空时由各通道使用内置标题兜底 */
  title?: string
  /** 条件修订前的旧条件（更新规则时记录，用于边沿触发重置） */
  previousCondition?: string
}

/* ==================================================================
 * dnd-util
 * ================================================================== */

/** - 维护与 AppConfig notification 默认值对齐的缺省 DND 窗口； */

/** 与 AppConfig notification 默认值对齐的缺省 DND 窗口 — 开始小时（22 点整进入免打扰） */
export const DEFAULT_DND_START = 22
/** 与 AppConfig notification 默认值对齐的缺省 DND 窗口 — 结束小时（次日 8 点整解除免打扰）。与 start 形成跨午夜窗口 */
export const DEFAULT_DND_END = 8

/** 免打扰时段配置结构 */
export interface DndWindowConfig {
  dndStart?: number
  dndEnd?: number
}

/**
 * 判断指定小时是否处于免打扰时段。
 * @param hour 当前小时（0-23）
 * @param dndStart 开始小时
 * @param dndEnd 结束小时
 */
export function isDndActive(hour: number, dndStart: number, dndEnd: number): boolean {
  const h = Math.floor(hour)
  const s = Math.floor(dndStart)
  const e = Math.floor(dndEnd)
  if (s > e) return h >= s || h < e
  if (s === e) return true
  return h >= s && h < e
}

/**
 * 基于配置判断指定时刻是否处于免打扰。
 * dndStart / dndEnd 任一缺失时视为未配置，返回 false。
 */
export function isDndActiveNow(cfg: DndWindowConfig, now: Date = new Date()): boolean {
  const { dndStart, dndEnd } = cfg
  if (dndStart == null || dndEnd == null) return false
  return isDndActive(now.getHours(), dndStart, dndEnd)
}

/** 计算勿扰持续小时数（相等视为全天 24） */
export function dndDurationHours(dndStart: number, dndEnd: number): number {
  if (dndStart > dndEnd) return 24 - dndStart + dndEnd
  if (dndStart === dndEnd) return 24
  return dndEnd - dndStart
}

/* ==================================================================
 * source
 * ================================================================== */

/** - 维护通知 source key → 简短中文标签映射； */

/**
 * 通知来源 → 简短中文标签（列表 / 抽屉 / 筛选 Tab）。
 * 命中规则：精确匹配 source key；带前缀变体在 notificationSourceLabel 中处理。
 */
export const NOTIFICATION_SOURCE_SHORT_LABELS: Record<string, string> = {
  'alert-rule': '告警',
  system: '系统',
  energy: '能耗',
  'energy-budget': '预算',
  'energy-anomaly': '能耗',
  'water-monitor': '用水',
  'device-monitor': '设备',
  emergency: '紧急',
  'home-mode': '模式',
  automation: '自动化',
  'environment-health': '环境',
  'earthquake-eew': '地震预警',
  'earthquake-catalog': '震情',
  earthquake: '地震',
  security: '安防',
  advisor: '智能顾问',
  hazard: '隐患',
  drill: '演习',
  voice: '语音',
  presence: '人员',
  'ha-connection': 'HA',
}

const ADVISOR_CATEGORY_LABELS: Record<string, string> = {
  security: '安防顾问',
  env: '环境顾问',
  energy: '能源顾问',
  water: '用水顾问',
  tip: '智能顾问',
}

/** 筛选 Tab 排序（不含 all） */
export const NOTIFICATION_FILTER_PRIORITY = [
  'alert-rule',
  'security',
  'environment-health',
  'earthquake',
  'energy-anomaly',
  'energy-budget',
  'energy',
  'advisor',
  'device-monitor',
  'water-monitor',
  'home-mode',
  'automation',
  'voice',
  'system',
] as const

function advisorSourceLabel(source: string): string | null {
  if (!source.startsWith('advisor-')) return null
  const category = source.slice('advisor-'.length)
  return ADVISOR_CATEGORY_LABELS[category] ?? '智能顾问'
}

/** 统计图表用：合并相近来源 */
export function normalizeNotificationSource(source?: string | null): string {
  const normalizedSource = String(source || '').trim()
  if (!normalizedSource || normalizedSource === 'system') return 'system'
  if (normalizedSource === 'alert-rule' || normalizedSource.startsWith('alert-rule')) return 'alert-rule'
  if (normalizedSource.startsWith('earthquake')) return 'earthquake'
  if (normalizedSource.startsWith('advisor-')) return 'advisor'
  if (normalizedSource === 'energy-budget') return 'energy-budget'
  if (normalizedSource.startsWith('energy')) return 'energy'
  if (
    normalizedSource === 'emergency' ||
    normalizedSource.startsWith('security') ||
    normalizedSource.startsWith('hazard') ||
    normalizedSource.startsWith('drill')
  ) {
    return 'security'
  }
  if (normalizedSource.startsWith('environment')) return 'environment-health'
  if (normalizedSource.startsWith('device')) return 'device-monitor'
  if (normalizedSource.startsWith('water')) return 'water-monitor'
  if (normalizedSource.startsWith('home-mode')) return 'home-mode'
  if (normalizedSource.startsWith('voice')) return 'voice'
  return normalizedSource
}

/** 筛选 Tab 用：保留更细粒度（如 energy-anomaly） */
export function normalizeNotificationFilterKey(source?: string | null): string {
  const filterSource = String(source || '').trim()
  if (!filterSource || filterSource === 'system') return 'system'
  if (filterSource === 'alert-rule' || filterSource.startsWith('alert-rule')) return 'alert-rule'
  if (filterSource.startsWith('earthquake')) return 'earthquake'
  if (filterSource.startsWith('advisor-')) return 'advisor'
  if (filterSource === 'energy-budget') return 'energy-budget'
  if (filterSource === 'energy-anomaly') return 'energy-anomaly'
  if (filterSource.startsWith('energy')) return 'energy'
  if (
    filterSource === 'emergency' ||
    filterSource.startsWith('security') ||
    filterSource.startsWith('hazard') ||
    filterSource.startsWith('drill')
  ) {
    return 'security'
  }
  if (filterSource.startsWith('environment')) return 'environment-health'
  if (filterSource.startsWith('device')) return 'device-monitor'
  if (filterSource.startsWith('water')) return 'water-monitor'
  if (filterSource.startsWith('home-mode')) return 'home-mode'
  if (filterSource === 'automation') return 'automation'
  if (filterSource.startsWith('voice')) return 'voice'
  return 'system'
}

/**
 * 生命安全 / 紧急类通知：不受「重要通知」开关与普通 DND 静音。
 * - level=danger 一律放行
 * - source 命中安防/紧急/地震预警/用水危急等前缀放行
 */
export function isLifeSafetyNotification(level: string | null | undefined, source?: string | null): boolean {
  if (String(level || '').toLowerCase() === 'danger') return true
  const safetySource = String(source || '')
    .trim()
    .toLowerCase()
  if (!safetySource) return false
  if (safetySource === 'emergency' || safetySource === 'security' || safetySource === 'water-monitor') return true
  if (safetySource.startsWith('security') || safetySource.startsWith('hazard') || safetySource.startsWith('drill'))
    return true
  if (safetySource.startsWith('earthquake')) return true
  if (safetySource.startsWith('water')) return true
  // HA（中枢）失联：它一断，安防 / 告警 / 自动化 / 场景全部失效，且设备离线告警本身会被
  // 后端抑制（状态不可信）—— 这条通知正是那批告警缺席的原因，因此不能被「重要通知」开关
  // 或免打扰静音，否则用户会在毫不知情的情况下失去全部告警能力。
  // 它仍用 warn 级别：中枢失联是系统性故障，不是家里的紧急事件，不占 danger 语义。
  if (safetySource === 'ha-connection' || safetySource.startsWith('ha-connection')) return true
  return false
}

/**
 * 返回通知来源的简短中文标签（列表抽屉/筛选Tab共用）。
 * 对 advisor-*、earthquake-*、energy-* 等带前缀变体做分类合并；未命中的未知来源兜底为「系统」。
 *
 * @param source 通知 source 字符串（可 null/undefined/空串）
 * @returns 中文标签（空或未知源返回「系统」，最长不超过 5 汉字）
 */
export function notificationSourceLabel(source?: string | null): string {
  const labelSource = String(source || '').trim()
  if (!labelSource) return '系统'
  if (NOTIFICATION_SOURCE_SHORT_LABELS[labelSource]) return NOTIFICATION_SOURCE_SHORT_LABELS[labelSource]

  const advisor = advisorSourceLabel(labelSource)
  if (advisor) return advisor

  if (labelSource.startsWith('alert-rule')) return '告警'
  if (labelSource.startsWith('earthquake')) return '地震'
  if (labelSource.startsWith('energy')) return '能耗'
  if (labelSource.startsWith('security') || labelSource.includes('linkage')) return '安防'
  if (labelSource.startsWith('environment')) return '环境'
  if (labelSource.startsWith('device')) return '设备'
  if (labelSource.startsWith('water')) return '用水'
  if (labelSource.startsWith('home-mode')) return '模式'
  if (labelSource.startsWith('voice')) return '语音'
  if (labelSource.startsWith('hazard')) return '隐患'
  if (labelSource.startsWith('drill')) return '演习'
  if (labelSource.startsWith('advisor')) return '智能顾问'
  return '系统'
}

/**
 * 判断给定通知 source 是否匹配前端筛选 Tab 的 filterKey（all/earthquake/security 等）。
 * 主要用于前端通知中心按 Tab 过滤本地列表；对 energy、advisor、earthquake 等带前缀的源做通配匹配。
 *
 * @param source   通知的 source 字段（可 null/undefined/空）
 * @param filterKey 筛选 Tab 的 key（"all" 表示不限制；其余见 NOTIFICATION_FILTER_PRIORITY）
 * @returns true 表示该通知源匹配筛选条件（可在当前 Tab 显示）
 */
export function matchesNotificationSourceFilter(source: string | null | undefined, filterKey: string): boolean {
  if (!filterKey || filterKey === 'all') return true
  const matchSource = String(source || '').trim()
  const normalized = normalizeNotificationFilterKey(matchSource)

  if (filterKey === 'system') {
    return !matchSource || normalized === 'system'
  }
  if (filterKey === 'earthquake') {
    return matchSource.startsWith('earthquake')
  }
  if (filterKey === 'advisor') {
    return matchSource.startsWith('advisor-')
  }
  if (filterKey === 'energy') {
    return matchSource.startsWith('energy') && !matchSource.startsWith('advisor-')
  }
  if (filterKey === 'security') {
    return (
      matchSource === 'emergency' ||
      matchSource.startsWith('security') ||
      matchSource.startsWith('hazard') ||
      matchSource.startsWith('drill')
    )
  }
  if (filterKey === 'device-monitor') {
    return matchSource.startsWith('device')
  }
  if (filterKey === 'environment-health') {
    return matchSource.startsWith('environment')
  }
  if (filterKey === 'water-monitor') {
    return matchSource.startsWith('water')
  }
  if (filterKey === 'home-mode') {
    return matchSource.startsWith('home-mode')
  }
  if (filterKey === 'voice') {
    return matchSource.startsWith('voice')
  }

  return normalized === filterKey || matchSource === filterKey
}

/** 前端筛选 Tab 项（key 用于匹配，label 用于展示中文标题） */
export type NotificationSourceFilter = { key: string; label: string }

/**
 * 从通知数组动态构建前端筛选 Tab（按出现次数 + 优先级排序）。
 * 首个 Tab 固定为「全部」；随后按 NOTIFICATION_FILTER_PRIORITY 顺序加入命中源，再追加超额源按计数排序的结果。
 *
 * @param notifications 通知数组（每项至少含 source 字段，可空）
 * @param options.minCount 最小出现次数（默认 1，低于该阈值的源不加入 Tab；避免极零散项污染 Tab 条）
 * @param options.maxTabs  Tab 总数上限（默认 10，含「全部」项；超额截断避免 Tab 条溢出）
 * @returns NotificationSourceFilter 数组（首项恒为 { key:'all', label:'全部' }，空输入返回仅含全部项的数组）
 */
export function buildNotificationSourceFilters(
  notifications: Array<{ source?: string | null }>,
  options?: { minCount?: number; maxTabs?: number },
): NotificationSourceFilter[] {
  const minCount = options?.minCount ?? 1
  const maxTabs = options?.maxTabs ?? 10
  const counts = new Map<string, number>()

  for (const n of notifications) {
    const key = normalizeNotificationFilterKey(n.source)
    counts.set(key, (counts.get(key) || 0) + 1)
  }

  const filters: NotificationSourceFilter[] = [{ key: 'all', label: '全部' }]
  const used = new Set<string>()

  for (const key of NOTIFICATION_FILTER_PRIORITY) {
    if ((counts.get(key) || 0) >= minCount) {
      filters.push({ key, label: notificationSourceLabel(key) })
      used.add(key)
    }
  }

  const extras = [...counts.entries()]
    .filter(([key, count]) => count >= minCount && !used.has(key))
    .sort((a, b) => b[1] - a[1])

  for (const [key] of extras) {
    if (filters.length >= maxTabs) break
    filters.push({ key, label: notificationSourceLabel(key) })
  }

  return filters
}

/**
 * 后端通知列表/统计接口用的 source 过滤 DSL（传递给数据库查询构建器使用）。
 *  - exact：完全等于 value；
 *  - startsWith：source 以 value 开头（如 earthquake 匹配 earthquake-*）；
 *  - or：子句的逻辑或（用于 security = security* + emergency + hazard* + drill* 组合）。
 */
export type NotificationSourceDbFilter =
  | { kind: 'exact'; value: string }
  | { kind: 'startsWith'; value: string }
  | { kind: 'or'; clauses: Array<{ exact?: string; startsWith?: string }> }

/** 通知统计 / 列表 API 的来源筛选（支持分组 Tab） */
export function buildNotificationSourceDbFilter(filterKey: string): NotificationSourceDbFilter | null {
  if (!filterKey || filterKey === 'all') return null
  if (filterKey === 'earthquake') return { kind: 'startsWith', value: 'earthquake' }
  if (filterKey === 'advisor') return { kind: 'startsWith', value: 'advisor-' }
  if (filterKey === 'energy') return { kind: 'startsWith', value: 'energy' }
  if (filterKey === 'security') {
    return {
      kind: 'or',
      clauses: [{ startsWith: 'security' }, { exact: 'emergency' }, { startsWith: 'hazard' }, { startsWith: 'drill' }],
    }
  }
  if (filterKey === 'device-monitor') return { kind: 'startsWith', value: 'device' }
  if (filterKey === 'environment-health') return { kind: 'startsWith', value: 'environment' }
  if (filterKey === 'water-monitor') return { kind: 'startsWith', value: 'water' }
  if (filterKey === 'home-mode') return { kind: 'startsWith', value: 'home-mode' }
  if (filterKey === 'voice') return { kind: 'startsWith', value: 'voice' }
  if (filterKey === 'system') return { kind: 'exact', value: 'system' }
  return { kind: 'exact', value: filterKey }
}
