/** 安防组件草稿的纯数据整形。 */
type SecurityCollections = {
  locks?: unknown[]
  cameras?: unknown[]
  presenceSensors?: unknown[]
  alarms?: unknown[]
  windows?: unknown[]
}

export function normalizeSecurityDraftProperties<T extends { security?: SecurityCollections }>(
  properties: T | null | undefined,
): T {
  const draftProperties = structuredClone((properties || {}) as T)
  draftProperties.security = {
    ...draftProperties.security,
    locks: draftProperties.security?.locks || [],
    cameras: draftProperties.security?.cameras || [],
    presenceSensors: draftProperties.security?.presenceSensors || [],
    alarms: draftProperties.security?.alarms || [],
    windows: draftProperties.security?.windows || [],
  } as T['security']
  return draftProperties
}
