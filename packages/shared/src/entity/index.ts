/**
 * 本文件由 2 个模块合并而成（台账见 docs/analysis/refactor/report.md）。
 *
 * 合并依据：index.ts 对 model.ts 做了完整转发（具名清单逐项覆盖 / export*），合并后公共导出面完全不变，只是去掉一层 barrel 转发。原文件：
 *   - index.ts
 *   - model.ts
 */

export {
  CLIMATE_KINDS,
  CLIMATE_RENDER_TYPES,
  CLIMATE_RENDER_TYPE_BY_KIND,
  type ClimateDeviceKind,
  type ClimateRenderType,
  isClimateDeviceKind,
  climateRenderTypeFromKind,
} from './device-kind'

/* ===== 以下来自 index.ts ===== */
/** `entity` 域的公开面：由根 barrel（`src/index.ts`）转发，调用方仍可只 import `@homeos/shared`。 */

/* ===== 以下来自 model.ts ===== */
/**
 * `entity` 域的实现：域判定、可控性、访问白名单、区域归属、引用收集、属性比较、同步优先级。
 *
 * 这些模块此前各自一个文件，但**只被同目录 `index.ts` 一起转出**（`index.ts` 是唯一的
 * 消费者），且共享同一批类型。合成一处后 `index.ts` 仍是唯一公开面，调用方写法不变。
 *
 * `device-kind.ts` **不并入**：`package.json` 的 `exports` 有
 * `"./entity/device-kind" -> "./src/entity/device-kind.ts"`，它是一条跨应用子路径契约。
 */

/* ------------------------------------------------------------------
 * domain
 * ------------------------------------------------------------------ */

/** 实体 domain 提取模块 */

/** 从 entity_id 提取 domain（如 light.living → light） */
export function getEntityDomain(entityId: string): string {
  // 防御性转换：容忍 null / undefined / 非字符串输入
  const id = String(entityId || '')
  const dot = id.indexOf('.')
  // dot > 0 确保 domain 非空（避免 ".living" 返回空串时误判）
  return dot > 0 ? id.slice(0, dot) : ''
}

/**
 * 从 entity_id 提取 object_id（末段，如 light.living_room → living_room）。
 *
 * 等价于 `id.split('.').pop() || id`：无 "." 时返回原值，末段为空（如 "light."）时同样回退原值，
 * 供前端展示兜底文案、后端生成变量名等场景统一使用，避免各处自行切分导致空串/undefined 差异。
 */
export function getEntityLeaf(entityId: string): string {
  const id = String(entityId || '')
  const dot = id.lastIndexOf('.')
  if (dot < 0) return id
  const leaf = id.slice(dot + 1)
  return leaf || id
}

/* ------------------------------------------------------------------
 * attr-value-equals-util
 * ------------------------------------------------------------------ */

/** - 判断两个属性值在业务语义上是否「无变化」，用于乐观匹配与变更通知判定； */

/**
 * 属性值业务语义相等判定（键序无关；数值容差 1）。
 *
 * @param a 前一属性值
 * @param b 后一属性值
 * @returns true 表示两值在业务比较语义下相等（无需触发响应式/乐观 bump）
 */
export function attrValueEquals(a: unknown, b: unknown): boolean {
  // Logic fix: C-4.1/路径5/候选5-A — NaN 读数丢失的传感器再次丢失时应视为"属性无变化"，
  // 避免响应式乐观 bump 与 UI 无意义刷新。IEEE 754 NaN≠NaN 正确，但此处业务比较语义要求两者等价。
  if (typeof a === 'number' && typeof b === 'number' && Number.isNaN(a) && Number.isNaN(b)) return true
  if (a === b) return true
  if (a == null || b == null) return a === b
  // Logic fix: 空串/纯空白不应被 Number() 归一为 0（否则 '' 会被判定等于 0），
  // 且 '' 与空白串应视为相等；与下方数字/字符串数值比较语义保持一致。
  if (typeof a === 'string' && a.trim() === '') {
    return typeof b === 'string' && b.trim() === ''
  }
  if (typeof b === 'string' && b.trim() === '') {
    return typeof a === 'string' && a.trim() === ''
  }
  if (typeof a === 'number' && typeof b === 'number') {
    if (Number.isNaN(a) || Number.isNaN(b)) return false
    return Math.abs(a - b) <= 1
  }
  if ((typeof a === 'number' || typeof a === 'string') && (typeof b === 'number' || typeof b === 'string')) {
    const na = Number(a)
    const nb = Number(b)
    if (Number.isFinite(na) && Number.isFinite(nb) && Math.abs(na - nb) <= 1) return true
  }
  if (typeof a !== typeof b) return false
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return false
    for (let i = 0; i < a.length; i++) {
      if (!attrValueEquals(a[i], b[i])) return false
    }
    return true
  }
  if (typeof a === 'object' && typeof b === 'object') {
    const ao = a as Record<string, unknown>
    const bo = b as Record<string, unknown>
    const keys = new Set([...Object.keys(ao), ...Object.keys(bo)])
    for (const k of keys) {
      if (!attrValueEquals(ao[k], bo[k])) return false
    }
    return true
  }
  return false
}

/* ------------------------------------------------------------------
 * sync-priority
 * ------------------------------------------------------------------ */

/** 实体同步优先级模块 */
/**
 * 初始同步 / 冷启动优先推送的控制类 domain（不含 lock；WS 网关可额外叠加）。
 * 不含 lock 的原因：初始同步阶段 lock 状态非紧急，避免与高频控制类抢带宽。
 */
export const DEFAULT_CRITICAL_DOMAINS = [
  'light', // 灯具：用户最常操作的实体
  'switch', // 开关：高频控制
  'cover', // 窗帘：状态需及时反馈
  'climate', // 恒温器：目标温度需即时显示
  'media_player', // 媒体播放器：播放状态需同步
  'fan', // 风扇：风速 / 状态
] as const

/**
 * 冷启动按需订阅时仍优先推送的关键 domain（含 lock）。
 * WS 网关在客户端建立长连接后用此清单决定哪些 domain 的状态变更立即推送。
 */
export const WS_PUSH_CRITICAL_DOMAINS = [...DEFAULT_CRITICAL_DOMAINS, 'lock'] as const

/**
 * 实体最小形状：仅需 entity_id 字段即可参与优先级排序。
 */
export type EntityIdLike = { entity_id?: string }

/**
 * 按关键域优先排序实体列表。
 *
 * @param entities        待排序实体数组
 * @param criticalDomains 关键 domain 清单（默认 DEFAULT_CRITICAL_DOMAINS）
 * @returns 新数组：关键域实体在前，其余在后；不修改原数组
 *
 * 实现说明：
 *  - 单元素或空数组直接返回，避免无谓拷贝；
 *  - 一次遍历分流到 hi / lo 两个缓冲区，再 concat，时间复杂度 O(n)；
 *  - lo 为空时直接返回 hi，避免产生多余的空数组拼接。
 */
export function sortEntitiesBySyncPriority<T extends EntityIdLike>(
  entities: T[],
  criticalDomains: readonly string[] = DEFAULT_CRITICAL_DOMAINS,
): T[] {
  if (!Array.isArray(entities) || entities.length <= 1) return entities || []
  // 兜底：传入空数组时回退到默认清单
  const critical = new Set(criticalDomains?.length ? criticalDomains : DEFAULT_CRITICAL_DOMAINS)
  const hi: T[] = []
  const lo: T[] = []
  for (const entity of entities) {
    if (critical.has(getEntityDomain(entity?.entity_id ?? ''))) hi.push(entity)
    else lo.push(entity)
  }
  return lo.length ? hi.concat(lo) : hi
}

/* ------------------------------------------------------------------
 * controllable
 * ------------------------------------------------------------------ */

/** 可控实体域判定模块 */

/** 支持控制弹窗 / 服务调用的实体域（与前端 entity-popup-registry 对齐） */
const CONTROLLABLE_DOMAINS = new Set([
  'light', // 灯具：亮度 / 色温 / 开关
  'switch', // 开关：通断
  'input_boolean', // 输入布尔：虚拟开关
  'climate', // 恒温器：目标温度 / 模式
  'fan', // 风扇：风速 / 摆风
  'media_player', // 媒体播放器：播放 / 音量 / 源
  'water_heater', // 热水器：目标温度
  'cover', // 窗帘 / 卷帘：位置 / 倾角
  'lock', // 门锁：上锁 / 解锁
  'vacuum', // 扫地机：清扫 / 回充
  'camera', // 摄像头：云台 / 截图
  'humidifier', // 加湿器：目标湿度
  'alarm_control_panel', // 安防面板：布防 / 撤防
  'siren', // 警报器：鸣响 / 静音
  'valve', // 阀门：开 / 关（水/气阀）
  'remote', // 遥控器：发送按键
  'select', // 下拉选择：选项切换
  'input_select', // 输入下拉：虚拟选项
  'number', // 数值滑块：设定数值
  'input_number', // 输入数值：虚拟数值
  'button', // 按钮：触发一次性动作
  'input_button', // 输入按钮：虚拟按钮
  'timer', // 计时器：开始 / 暂停 / 取消
  'counter', // 计数器：增减 / 重置
  'input_text', // 输入文本：虚拟文本框
])

/**
 * 判断指定 domain 是否属于可控域。
 *
 * @param domain HA domain（如 "light"）
 * @returns true 表示该 domain 在可控白名单中
 *
 * 调用场景：自动化编辑器过滤可选动作实体、语音控制候选筛选。
 */
export function isControllableEntityDomain(domain: string): boolean {
  return CONTROLLABLE_DOMAINS.has(String(domain || '').toLowerCase())
}

/**
 * 判断指定 entity_id 是否属于可控实体。
 *
 * @param entityId HA entity_id（如 "light.living"）
 * @returns true 表示该实体的 domain 在可控白名单中
 *
 * 实现说明：直接以 "." 分割取首段作为 domain，避免引入 getEntityDomain 依赖。
 */
export function isControllableEntityId(entityId: string): boolean {
  const domain = entityId.split('.')[0] || ''
  return isControllableEntityDomain(domain)
}

/* ------------------------------------------------------------------
 * area
 * ------------------------------------------------------------------ */

/** 实体房间（Area）解析模块 */

/**
 * 实体 attributes 中与房间相关的字段（弱类型，来自 HA 原始数据）。
 */
export interface EntityAreaAttrs {
  /** HA area_registry 中的房间 ID（如 "living_room"） */
  area_id?: unknown
  /** HA area_registry 中的房间显示名（如 "客厅"） */
  area_name?: unknown
}

/**
 * 解析后的房间信息，id / name 均为非空字符串。
 */
export interface EntityAreaInfo {
  /** 房间 ID（优先使用 area_id，缺失时回退为 area_name） */
  id: string
  /** 房间名（优先使用 area_name，缺失时回退为 area_id） */
  name: string
  /** 前端展示用文本（当前等同于 name） */
  display: string
}

/** 从实体 attributes 解析房间（优先 registry 补全后的 area_id + area_name） */
export function resolveEntityArea(attrs?: EntityAreaAttrs | null): EntityAreaInfo | null {
  const id = String(attrs?.area_id ?? '').trim()
  const name = String(attrs?.area_name ?? '').trim()
  // 两者皆空表示该实体未分配房间
  if (!id && !name) return null
  // 互为兜底：缺哪个就用另一个补
  const resolvedId = id || name
  const resolvedName = name || id
  return {
    id: resolvedId,
    name: resolvedName,
    display: resolvedName,
  }
}

/**
 * 判断实体是否匹配指定的房间筛选条件。
 *
 * @param attrs       实体 attributes（含 area_id / area_name）
 * @param filterAreaId 筛选用 area_id；空字符串表示不限制房间
 * @returns true 表示该实体属于目标房间（或不限制房间时恒为 true）
 *
 * 匹配规则：area_id 或 area_name 任一命中 filterAreaId 即可，
 * 以兼容用户既可能按 ID 也可能按名称筛选的场景。
 */
export function entityMatchesAreaFilter(attrs: EntityAreaAttrs | undefined, filterAreaId: string): boolean {
  const filter = String(filterAreaId ?? '').trim()
  // 空筛选 = 不限制，直接放行
  if (!filter) return true
  const area = resolveEntityArea(attrs)
  if (!area) return false
  // 同时匹配 id 与 name，兼容按名称筛选
  return area.id === filter || area.name === filter
}

/* ------------------------------------------------------------------
 * access
 * ------------------------------------------------------------------ */

/** 实体访问控制模块 */
/**
 * JWT 用户最小形状，仅包含访问控制所需字段。
 * 与后端鉴权中间件下发的 token claim 对齐。
 */
export interface JwtUserLike {
  /** 实体可见性白名单（domain 或 entity_id 前缀），为空表示不受限 */
  restrictions?: string[]
  /** HomeOS 用户 ID */
  userId?: string
  /** 登录用户名 */
  username?: string
}

/**
 * 解析用户的实体可见性限制。
 *
 * @param user JWT 用户对象，可为空
 * @returns
 *  - `null`：无过滤，调用方应放行全部实体。
 *  - `string[]`：生效的限制前缀列表。
 */
export function resolveEntityRestrictions(user?: JwtUserLike | null): string[] | null {
  const r = user?.restrictions
  return Array.isArray(r) && r.length > 0 ? r : null
}

/**
 * 判断指定实体是否对当前用户可见。
 *
 * @param entityId HA entity_id（如 "light.living"）
 * @param userOrRestrictions 用户对象，或已解析的限制前缀数组
 * @returns true 表示允许该用户访问此实体
 *
 * 实现要点：
 *  - null / 空白名单（[] 归一为 null）直接放行；受限时仅空 entityId 拒绝；
 *  - 限制条目 ≤ 4 时走线性 some（小集合更省事，且支持 domain-only 匹配）；
 *  - 限制条目 > 4 时先取一次 domain，避免每次 indexOf，仍兼容前缀匹配。
 */
export function isEntityAllowed(entityId: string, userOrRestrictions?: JwtUserLike | string[] | null): boolean {
  const restrictions = Array.isArray(userOrRestrictions)
    ? userOrRestrictions
    : resolveEntityRestrictions(userOrRestrictions as JwtUserLike | null)
  if (restrictions === null || restrictions.length === 0) return true
  if (!entityId) return false

  // 小集合：直接线性扫描，并兼容 domain-only 形式的限制项
  if (restrictions.length <= 4) {
    return restrictions.some((prefix) =>
      prefix.includes('.')
        ? // Logic fix: 含 "." 的限制项仅当以 "." 结尾时才按前缀匹配，
          // 否则必须精确等于 entity_id，避免 "light.living" 误匹配 "light.living_room"。
          prefix.endsWith('.')
          ? entityId.startsWith(prefix)
          : entityId === prefix
        : matchesDomainOnly(entityId, prefix),
    )
  }

  // 大集合：预先取出 domain，避免每条限制重复解析
  const dotIdx = entityId.indexOf('.')
  const domain = dotIdx > 0 ? entityId.slice(0, dotIdx) : entityId
  return restrictions.some((prefix) => {
    if (prefix.includes('.')) {
      return prefix.endsWith('.') ? entityId.startsWith(prefix) : entityId === prefix
    }
    // 不含 "." 的限制项视为 domain 级别精确匹配，避免 "light" 误匹配 "light_meter.total"
    return domain === prefix
  })
}

/**
 * 判断 entityId 是否匹配"仅 domain"形式的限制项。
 *
 * @param entityId 待判定的实体 ID
 * @param prefix   限制项；若含 "." 则按前缀逻辑在外层处理，此处返回 false
 * @returns true 表示 entityId 的 domain 等于 prefix
 */
function matchesDomainOnly(entityId: string, prefix: string): boolean {
  if (prefix.includes('.')) return false
  return getEntityDomain(entityId) === prefix
}

/**
 * 按用户权限批量过滤实体列表。
 *
 * @param entities 实体数组，元素至少包含 entity_id 字段
 * @param user     JWT 用户对象
 * @returns 过滤后的实体数组（不修改原数组）
 *
 * 优化路径：
 *  - 无限制（null / 空白名单）：原数组直接返回；
 *  - 限制条目 > 4：构建 domainSet / exactSet / prefixSet 三组索引一次过滤，避免对每个实体多次 indexOf；
 *  - 否则退化为逐个 isEntityAllowed。
 */
export function filterEntitiesByAccess<T extends { entity_id: string }>(entities: T[], user?: JwtUserLike | null): T[] {
  const restrictions = resolveEntityRestrictions(user)
  if (restrictions === null) return entities

  if (restrictions.length > 4) {
    // 预构建索引以避免 O(n*m) 的重复字符串解析
    const domainSet = new Set<string>()
    const exactSet = new Set<string>()
    const prefixSet = new Set<string>()
    for (const r of restrictions) {
      if (r.includes('.')) {
        // 含 "." 的限制项：可能是完整 entity_id，也可能以 "." 结尾表示前缀。
        // 仅按「精确 / 前缀」匹配，绝不能据此放行整个 domain，否则
        // [light.a, switch.b, cover.c, fan.d, lock.e] 这类 >4 条限制会越权放行所有 light.* 等。
        // Logic fix: 仅当以 "." 结尾时才加入前缀集合，否则 "light.living" 会误匹配 "light.living_room"。
        exactSet.add(r)
        if (r.endsWith('.')) prefixSet.add(r)
      } else {
        // 不含 "." 的限制项：仅按 domain 精确匹配
        domainSet.add(r)
      }
    }
    return entities.filter((e) => {
      if (exactSet.has(e.entity_id)) return true
      const d = getEntityDomain(e.entity_id)
      if (domainSet.has(d)) return true
      for (const p of prefixSet) {
        if (e.entity_id.startsWith(p)) return true
      }
      return false
    })
  }

  return entities.filter((e) => isEntityAllowed(e.entity_id, restrictions))
}

/* ------------------------------------------------------------------
 * references
 * ------------------------------------------------------------------ */

/** 实体反向引用模块 — 前后端 API 契约 */

/** 实体反向引用（哪些功能配置了该 entity_id）— 前后端 API 契约 */

/**
 * 实体引用来源类型。
 *  - automation / scene / script / template：HA 原生配置实体
 *  - home_mode / alert_rule / security_*：HomeOS 业务功能
 *  - favorite / widget / footer：前端布局类引用
 *  - binding / system_config / env_sensor / media / whole_home_off：系统级配置
 */
export type EntityReferenceKind =
  | 'automation'
  | 'scene'
  | 'script'
  | 'template'
  | 'home_mode'
  | 'alert_rule'
  | 'favorite'
  | 'widget'
  | 'binding'
  | 'security_mode'
  | 'security_zone'
  | 'env_sensor'
  | 'system_config'
  | 'footer'
  | 'whole_home_off'
  | 'media'
  | 'other'

/**
 * 实体在引用中扮演的角色。
 *  - trigger / condition / action：自动化三要素
 *  - member / watch / binding：归属 / 监视 / 绑定关系
 *  - display / favorite / config / reference：展示 / 收藏 / 配置 / 一般引用
 */
export type EntityReferenceRole =
  | 'trigger'
  | 'condition'
  | 'action'
  | 'member'
  | 'watch'
  | 'binding'
  | 'display'
  | 'favorite'
  | 'config'
  | 'reference'

/**
 * 单条反向引用记录。
 */
export interface EntityReferenceItem {
  /** 引用来源类型 */
  kind: EntityReferenceKind
  /** 来源功能项 ID（如自动化 ID、组件 ID） */
  id: string
  /** 来源功能项显示名 */
  name: string
  /** 该实体在来源中的角色 */
  role: EntityReferenceRole
  /** 附加说明（如触发条件摘要、模板表达式等） */
  detail?: string
  /** 前端深链路径（含 query） */
  path?: string
  /** 该引用是否处于启用状态（自动化 / 组件可能被禁用） */
  enabled?: boolean
}

/**
 * 反向引用查询响应。
 */
export interface EntityReferencesResponse {
  entityId: string
  /** 引用总数 */
  total: number
  /** 按 kind 分类的计数（用于分组标题） */
  counts: Partial<Record<EntityReferenceKind, number>>
  /** 引用明细列表 */
  items: EntityReferenceItem[]
}

/**
 * 解绑请求：指定要移除的来源类型与 ID。
 */
export interface EntityReferenceUnlinkRequest {
  /** 来源类型 */
  kind: EntityReferenceKind
  /** 来源功能项 ID */
  id: string
  /** 附加说明（可选，用于日志） */
  detail?: string
}

/**
 * 解绑动作类型（用于前端提示用户后续操作）。
 *  - cleared：清除了引用字段
 *  - filtered：从列表中过滤掉
 *  - removed_item：移除了列表项
 *  - deleted_rule / deleted_widget：删除了整条规则 / 组件
 *  - updated：更新了配置
 */
export type EntityReferenceUnlinkAction =
  | 'cleared'
  | 'filtered'
  | 'removed_item'
  | 'deleted_rule'
  | 'deleted_widget'
  | 'updated'

/**
 * 解绑结果：包含操作是否成功、动作类型、剩余引用快照。
 */
export interface EntityReferenceUnlinkResult {
  entityId: string
  /** 是否成功 */
  ok: boolean
  /** 实际执行的动作（用于前端 toast 提示） */
  action?: EntityReferenceUnlinkAction
  /** 附加消息（如失败原因） */
  message?: string
  /** 解绑后剩余的引用快照（前端可据此刷新列表而无需重新请求） */
  remaining: EntityReferencesResponse
}

/**
 * 引用来源类型 → 中文标签映射（列表 / 分组标题用）。
 */
export const ENTITY_REFERENCE_KIND_LABELS: Record<EntityReferenceKind, string> = {
  automation: '自动化',
  scene: '场景',
  script: '脚本',
  template: '模板实体',
  home_mode: '家庭模式',
  alert_rule: '告警规则',
  favorite: '收藏',
  widget: '面板组件',
  binding: '系统绑定',
  security_mode: '安防模式',
  security_zone: '安防区域',
  env_sensor: '环境映射',
  system_config: '系统配置',
  footer: '仪表盘页脚',
  whole_home_off: '全屋关闭',
  media: '影音',
  other: '其他',
}

/**
 * 引用角色 → 中文标签映射（明细列表用）。
 */
export const ENTITY_REFERENCE_ROLE_LABELS: Record<EntityReferenceRole, string> = {
  trigger: '触发',
  condition: '条件',
  action: '动作',
  member: '成员',
  watch: '监视',
  binding: '绑定',
  display: '展示',
  favorite: '收藏',
  config: '配置',
  reference: '引用',
}

/** 前端分组展示顺序 */
export const ENTITY_REFERENCE_KIND_ORDER: EntityReferenceKind[] = [
  'automation',
  'scene',
  'script',
  'template',
  'home_mode',
  'alert_rule',
  'binding',
  'env_sensor',
  'security_mode',
  'security_zone',
  'favorite',
  'widget',
  'footer',
  'whole_home_off',
  'media',
  'system_config',
  'other',
]

/** 布局类引用（移除后需前端重载 layout） */
export const LAYOUT_ENTITY_REFERENCE_KINDS: ReadonlySet<EntityReferenceKind> = new Set([
  'favorite',
  'widget',
  'binding',
  'security_mode',
  'security_zone',
  'footer',
  'whole_home_off',
])

/** 系统配置类引用（移除后需强制刷新 system config） */
export const SYSTEM_CONFIG_ENTITY_REFERENCE_KINDS: ReadonlySet<EntityReferenceKind> = new Set([
  'env_sensor',
  'system_config',
  'media',
])

/** 后端 unlink 已实现的引用类型（其余仅展示，不可移除） */
export const UNLINKABLE_ENTITY_REFERENCE_KINDS: ReadonlySet<EntityReferenceKind> = new Set([
  'automation',
  'scene',
  'script',
  'template',
  'home_mode',
  'alert_rule',
  'favorite',
  'widget',
  'binding',
  'footer',
  'whole_home_off',
  'security_mode',
  'security_zone',
  'env_sensor',
  'system_config',
  'media',
])
