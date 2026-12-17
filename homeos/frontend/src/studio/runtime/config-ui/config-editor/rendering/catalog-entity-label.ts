/** 3D 配置面板（`openInteraction3dEditor`）里的实体展示名。 */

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
