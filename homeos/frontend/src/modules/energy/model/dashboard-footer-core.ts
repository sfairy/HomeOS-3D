/** 仪表盘底栏的纯数据默认值与规范化（轻量模块：入口布局默认值/持久化只依赖这里，不引入能源字段表与绑定元数据）。 */
import type {
  DashboardFooterConfig,
  DashboardFooterItem,
  DashboardFooterItemPartial,
} from '@/modules/dashboard/model/dashboard-footer'

/**
 * 单条底栏项
 *
 * 以默认值合并用户传入的部分字段，生成完整的 DashboardFooterItem。
 *
 * @param partial - 部分字段；未提供时使用默认值。
 * @returns 合并后的完整底栏项（id 缺失时基于时间戳 + 随机数生成）。
 */
export function createFooterItem(partial: DashboardFooterItemPartial = {}): DashboardFooterItem {
  return {
    id: partial.id || `ef-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    enabled: partial.enabled !== false,
    kind: partial.kind || 'binding',
    source: partial.source || 'grid',
    primaryField: partial.primaryField || '',
    secondaryField: partial.secondaryField || '',
    entityId: partial.entityId || '',
    attrName: partial.attrName || '',
    label: partial.label || '',
    secondaryLabel: partial.secondaryLabel || partial.subLabel || '',
    unit: partial.unit || '',
    icon: partial.icon || '⚡',
    color: partial.color || 'yellow',
    showProgress: !!partial.showProgress,
    progressMax: partial.progressMax ?? 200,
    // 未指定时跟随 ★ 主账户（勿默认写 0，否则主账户非首行时读错）
    ...(typeof partial.accountIndex === 'number' ? { accountIndex: partial.accountIndex } : {}),
  }
}

/**
 * 默认底栏项（对齐原 Dashboard 硬编码 7 卡）
 *
 * @returns 默认底栏项数组，覆盖电网日 / 月 / 上月 / 年 / 余额 / 数据日期。
 */
export function createDefaultDashboardFooterItems(): DashboardFooterItem[] {
  return [
    createFooterItem({
      id: 'ef-grid-daily',
      source: 'grid',
      primaryField: 'dailyNum',
      secondaryField: 'dailyCost',
      icon: '⚡',
      color: 'yellow',
    }),
    createFooterItem({
      id: 'ef-grid-month',
      source: 'grid',
      primaryField: 'monthNum',
      secondaryField: 'monthCost',
      icon: '📊',
      color: 'purple',
    }),
    createFooterItem({
      id: 'ef-grid-last-month',
      source: 'grid',
      primaryField: 'lastMonthNum',
      secondaryField: 'lastMonthCost',
      icon: '📋',
      color: 'cyan',
    }),
    createFooterItem({
      id: 'ef-grid-year',
      source: 'grid',
      primaryField: 'yearNum',
      secondaryField: 'yearCost',
      icon: '📈',
      color: 'green',
    }),
    createFooterItem({
      id: 'ef-grid-balance',
      source: 'grid',
      primaryField: 'balance',
      icon: '💰',
      color: 'gold',
      showProgress: true,
      progressMax: 200,
    }),
    createFooterItem({
      id: 'ef-grid-date',
      source: 'grid',
      primaryField: 'dailyDate',
      icon: '📅',
      color: 'blue',
    }),
  ]
}

/**
 * 创建默认的仪表盘底栏配置（已启用 + 默认项列表）。
 *
 * @returns 默认 DashboardFooterConfig 对象。
 */
export function createDefaultDashboardFooter(): DashboardFooterConfig {
  return {
    enabled: true,
    items: createDefaultDashboardFooterItems(),
  }
}

/** 快速添加预设 */
export const DASHBOARD_FOOTER_PRESETS: DashboardFooterItemPartial[] = [
  {
    key: 'grid-daily',
    source: 'grid',
    primaryField: 'dailyNum',
    secondaryField: 'dailyCost',
    icon: '⚡',
    color: 'yellow',
  },
  {
    key: 'grid-month',
    source: 'grid',
    primaryField: 'monthNum',
    secondaryField: 'monthCost',
    icon: '📊',
    color: 'purple',
  },
  {
    key: 'grid-balance',
    source: 'grid',
    primaryField: 'balance',
    icon: '💰',
    color: 'gold',
    showProgress: true,
  },
  { key: 'gas-balance', source: 'gas', primaryField: 'balance', icon: '🔥', color: 'orange' },
  {
    key: 'gas-month',
    source: 'gas',
    primaryField: 'monthNum',
    secondaryField: 'monthCost',
    icon: '🔥',
    color: 'orange',
  },
  { key: 'water-balance', source: 'water', primaryField: 'balance', icon: '💧', color: 'cyan' },
  { key: 'ct-balance', source: 'ct', primaryField: 'balance', icon: '📶', color: 'blue' },
  { key: 'ct-data', source: 'ct', primaryField: 'dataRemaining', icon: '📶', color: 'teal' },
  { key: 'cu-balance', source: 'cu', primaryField: 'balance', icon: '📱', color: 'purple' },
  { key: 'cu-data', source: 'cu', primaryField: 'dataRemaining', icon: '📱', color: 'teal' },
  { key: 'entity-custom', kind: 'entity', icon: '📡', color: 'rose' },
]

/**
 * 规范化底栏配置：合并默认值、校验 items 数组。
 *
 * @param raw - 用户输入的部分配置；为空或非对象时返回默认配置。
 * @returns 合并并清洗后的完整 DashboardFooterConfig。
 */
export function normalizeDashboardFooter(
  raw: Partial<DashboardFooterConfig> | null | undefined,
): DashboardFooterConfig {
  const base = createDefaultDashboardFooter()
  if (!raw || typeof raw !== 'object') return base
  const items = Array.isArray(raw.items) && raw.items.length ? raw.items.map((it) => createFooterItem(it)) : base.items
  return {
    enabled: raw.enabled !== false,
    items,
  }
}
