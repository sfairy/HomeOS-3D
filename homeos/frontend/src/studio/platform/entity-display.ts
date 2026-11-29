/**
 * 实体**展示名**的统一解析（studio 侧：场景检查器、3D 配置面板、仪表盘编辑器共用）。
 *
 * 为什么不直接印 `entity_id`：`weather.wulumuqi` / `light.ke_ting_2` 对用户没有语义，
 * 用户明确反馈过「显示实体名，不要显示实体 ID」。所以这里的解析链只回答「这个实体
 * 叫什么」，**解析不到就返回空串**，由各调用方给占位文案；实体 ID 只允许出现在
 * `title`（悬停排障）与下拉列表的次级行（消歧）。
 *
 * 解析顺序（先细后粗）：
 * 1. 实时状态的 `friendly_name`（状态中枢可能包一层 `newState`）——HA 里改名立即生效；
 * 2. 实体目录里的 `attributes.friendly_name`；
 * 3. 实体目录里的 `name` / `original_name`；
 * 4. 实体所属设备的显示名。HA 的 `has_entity_name` 实体自身常常没有名字，例如
 *    `weather.wulumuqi` 的目录 `name` 是空串，名字只在设备上（`乌鲁木齐`）。
 */

/** 实体 / 状态对象的最小形状：只要名字相关的字段。 */
type NamedEntityRecord = {
  attributes?: { friendly_name?: unknown } | null
  name?: unknown
  original_name?: unknown
  originalName?: unknown
  newState?: unknown
}

/** 事件载荷可能包一层 `newState`；普通状态对象与纯 state 字符串也一并吃下。 */
export function unwrapEntityState(input: unknown): NamedEntityRecord | null {
  if (!input || typeof input !== 'object') return null
  const wrapped = (input as { newState?: unknown }).newState
  return (wrapped && typeof wrapped === 'object' ? wrapped : input) as NamedEntityRecord
}

/** 一个候选对象上的展示名：`attributes.friendly_name` → `name` → `original_name`。 */
function candidateName(source: unknown): string {
  if (!source || typeof source !== 'object') return ''
  const record = source as NamedEntityRecord
  const friendlyName = record.attributes?.friendly_name
  if (typeof friendlyName === 'string' && friendlyName.trim()) return friendlyName.trim()
  for (const rawName of [record.name, record.original_name, record.originalName]) {
    if (typeof rawName === 'string' && rawName.trim()) return rawName.trim()
  }
  return ''
}

/**
 * 实体展示名。**不回落实体 ID**：都解析不到时返回空串。
 *
 * @param entityId 实体 ID：只用来判定「有没有绑定」，不会出现在返回值里
 * @param entity  实体目录项（编辑器 `entities` / 3D 配置面板目录）
 * @param state   状态中枢里的状态（Map / 普通对象均可，可带 `newState` 包装）
 * @param deviceName 实体所属设备的显示名（`name_by_user || name`）
 */
export function entityDisplayName(entityId: string, entity?: unknown, state?: unknown, deviceName?: unknown): string {
  // 空 ID 就是「未绑定」：哪怕调用方顺手塞了实体对象，也不能把名字当成已绑定。
  if (!entityId) return ''
  for (const candidate of [state, unwrapEntityState(state), entity]) {
    const text = candidateName(candidate)
    if (text) return text
  }
  return typeof deviceName === 'string' ? deviceName.trim() : ''
}
