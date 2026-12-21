import { createLightStream } from '../devices/light/light'

const defaultCapabilitiesByDomain: Record<string, any[]> = {
    switch: ['toggle'],
    input_boolean: ['toggle'],
    light: ['toggle'],
    select: ['select'],
    input_select: ['select'],
    number: ['number'],
    input_number: ['number'],
    button: ['press'],
    input_button: ['press'],
    climate: ['climate'],
    fan: ['fan'],
    cover: ['cover'],
    media_player: ['media_player'],
    sensor: [],
    binary_sensor: [],
  },
  capabilityAdapterByDomain = new Map<string, any>(),
  entityRoleSet = new Set(['control', 'state', 'status'])

export function registerDeviceCapabilityAdapter(domain: any, adapter: any): () => void {
  if (!domain || !adapter || typeof adapter != 'object') return () => {}
  capabilityAdapterByDomain.set(String(domain), adapter)
  return () => capabilityAdapterByDomain.delete(String(domain))
}

export function deviceCapabilityAdapter(lookupDomain: any) {
  return capabilityAdapterByDomain.get(String(lookupDomain || '')) || null
}
const resolveDomain = (rawEntityId: any) => String(rawEntityId || '').split('.')[0]
export function entityCapabilities(entity: any, state: any = null) {
  const entityId = entity?.entityId || entity?.entity_id || '',
    entityDomain = entity?.domain || resolveDomain(entityId),
    liveState = state?.newState || state || {},
    stateAttributes = liveState.attributes || entity?.attributes || {},
    registeredAdapter = deviceCapabilityAdapter(entityDomain),
    capabilities = [...(registeredAdapter?.capabilities || defaultCapabilitiesByDomain[entityDomain] || [])],
    supportedFeatures = stateAttributes.supported_features
  return {
    entityId: entityId,
    domain: entityDomain,
    deviceId: entity?.deviceId || entity?.device_id || '',
    disabledBy: entity?.disabledBy || entity?.disabled_by || null,
    enabled: entity?.enabled !== false,
    status: entity?.status || entity?.syncStatus || '',
    name: entity?.name || entity?.friendlyName || stateAttributes.friendly_name || entityId,
    available:
      liveState.available !== false &&
      !['unknown', 'unavailable'].includes(String(liveState.state || '').toLowerCase()),
    capabilities: capabilities,
    writable: capabilities.length > 0,
    readable: true,
    attributes: stateAttributes,
    supportedFeatures: Number.isInteger(supportedFeatures) ? supportedFeatures : 0,
    adapter: registeredAdapter?.name || null,
  }
}
export function deviceEntityCatalog(entities: any[] = [], deviceId = '', statesByEntityId: any = new Map()) {
  return deviceId
    ? entities
        .filter((candidateEntity) => (candidateEntity.deviceId || candidateEntity.device_id) === deviceId)
        .map((matchedEntity) =>
          entityCapabilities(
            matchedEntity,
            statesByEntityId instanceof Map
              ? statesByEntityId.get(matchedEntity.entityId)
              : (statesByEntityId || {})[matchedEntity.entityId],
          ),
        )
        .filter((capability) => capability.entityId)
        .sort(
          (leftCapability, rightCapability) =>
            leftCapability.domain.localeCompare(rightCapability.domain) ||
            leftCapability.name.localeCompare(rightCapability.name) ||
            leftCapability.entityId.localeCompare(rightCapability.entityId),
        )
    : []
}

/** 规范化设备实体选择：控制/状态角色只保留目录里存在且不重复的条目，不可写控制降级为只读状态。 */
export function normalizeDeviceEntitySelection(selection: any[] = [], catalog: any[] = []) {
  const capabilityById = new Map(catalog.map((capability) => [capability.entityId, capability])),
    seenRoleKeys = new Set<string>()
  return selection
    .filter((entry) => {
      const roleKey = `${entry?.entityId}:${entry?.role}`
      return !entityRoleSet.has(entry?.role) || seenRoleKeys.has(roleKey) || !capabilityById.has(entry.entityId)
        ? false
        : (seenRoleKeys.add(roleKey), true)
    })
    .map((entry) => {
      const capability = capabilityById.get(entry.entityId),
        role = entry.role === 'control' && !capability.writable ? 'state' : entry.role
      return { entityId: capability.entityId, role, capabilities: [...capability.capabilities] }
    })
}

/** 设备实体角色文案（与 0.9.8 一致）。 */
export function deviceEntityRoleLabel(role: any) {
  return ({ control: '弹窗控制', state: '只读状态', status: '状态判断' } as Record<string, string>)[role] || '不显示'
}

/** 读取设备候选实体：过滤禁用/失效实体，等实时状态确认可用性后回填属性（3s 超时/代次变化丢弃）。 */
export async function readDeviceCandidates(
  entities: any[],
  deviceKind: string,
  catalogSource: string,
  signal: AbortSignal,
  createStream: typeof createLightStream = createLightStream,
): Promise<any[] | null> {
  const candidates = (entities || []).filter(
    (entity) =>
      entity.enabled !== false &&
      !entity.disabledBy &&
      !entity.disabled_by &&
      !['disabled', 'missing'].includes(entity.status || entity.syncStatus) &&
      (entity.entityId?.startsWith('sensor.') ||
        (deviceKind === 'smallcar' && entity.entityId?.startsWith('binary_sensor.'))),
  )
  if (!candidates.length || signal.aborted) return []
  const entityIds: string[] = candidates.map((entity) => entity.entityId)
  let stream: any
  let timeoutId: any
  let onAbort: any
  try {
    return await new Promise((resolve) => {
      let latest: any[] = []
      onAbort = () => resolve(null)
      signal.addEventListener('abort', onAbort, { once: true })
      timeoutId = setTimeout(() => resolve(latest), 3000)
      stream = createStream({
        onInvalidate: onAbort,
        onStates(states: Record<string, any>, source?: string, connected?: boolean) {
          if (!Object.keys(states).length) return
          if ((catalogSource || '') !== (source || '')) return onAbort()
          if (connected === false) return resolve([])
          const unavailableDomains = new Set<string>()
          for (const candidateEntityId of entityIds) {
            const state = states[candidateEntityId]
            if (state?.haSource && state.haSource !== catalogSource) return onAbort()
            if (!state || state.available === false || ['unknown', 'unavailable'].includes(state.state))
              unavailableDomains.add(resolveDomain(candidateEntityId))
          }
          latest = candidates
            .filter((entity) => !unavailableDomains.has(resolveDomain(entity.entityId)))
            .map((entity) => ({ ...entity, attributes: states[entity.entityId].attributes || {} }))
          unavailableDomains.size || resolve(latest)
        },
      })
      stream.configure(entityIds)
      stream.setActive(true)
    })
  } finally {
    clearTimeout(timeoutId)
    signal.removeEventListener('abort', onAbort)
    stream?.dispose()
  }
}
