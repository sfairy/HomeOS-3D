/**
 * 3D 配置面板（`openInteraction3dEditor`）里的实体展示名。
 *
 * 面板上的绑定按钮与 `select` 选项都该印**名字**：`weather.wulumuqi` /
 * `light.ke_ting_2` 这类实体 ID 对用户没有语义（用户明确反馈过）。ID 只允许出现在
 * `title` 与下拉列表的次级行，供排障与消歧。
 *
 * 解析顺序：实时 `friendly_name` → 实体目录里的 `name` / `original_name` → 实体所属
 * 设备名（HA 的 `has_entity_name` 实体自身常常没有名字）。**实体名严格优先于设备名**：
 * 同一台设备的多个实体（烟雾 / 电量 / 工作状态）如果都印设备名，按钮会无法区分。
 * 都解析不到时返回空串，由调用方给占位文案。
 */

/** 读一个实体在面板目录里的展示名；找不到 / 只能拿到实体 ID 时返回空串。 */
export function catalogEntityLabel(editorHost: any, entityId: unknown): string {
  const entityKey = String(entityId || '')
  if (!entityKey) return ''
  const entityRecord = (editorHost?.entities || []).find(
    (candidateEntity: any) => (candidateEntity.entityId || candidateEntity.entity_id) === entityKey,
  )
  // 状态中枢在配置面板里可能是 Map，也可能是序列化快照那样的普通对象。
  const stateMap = editorHost?.states,
    entityState = stateMap instanceof Map ? stateMap.get(entityKey) : (stateMap || {})[entityKey],
    liveState = entityState?.newState || entityState,
    liveFriendlyName = liveState?.attributes?.friendly_name
  if (typeof liveFriendlyName === 'string' && liveFriendlyName.trim()) return liveFriendlyName.trim()
  if (!entityRecord) return ''
  // 实体自己的名字优先于设备名（见文件头的解析顺序说明）。
  const catalogName = String(
    entityRecord.attributes?.friendly_name || entityRecord.name || entityRecord.original_name || '',
  ).trim()
  if (catalogName && catalogName !== entityKey) return catalogName
  // 实体自身没名字时才退到设备名；它最后一级是实体 ID，要判掉。
  const resolved = String(editorHost?.pickers?.entityLabel?.(entityRecord) || '').trim()
  return resolved === entityKey ? '' : resolved
}
