import { createLightStream } from '@/studio/runtime/light/light'

/**
 * 0.9.6 设备实体在线核对（`mo()`）。
 *
 * 选取 `smallcar` / `switch-console` 这类强依赖实体在线状态到设备时：
 * - 只核对启用的 `sensor.*`（smallcar 额外包含 `binary_sensor.*`）；
 * - 通过实时连接订阅这些实体，3 秒内拿到快照才采信；
 * - 目录来源（`haSource`）不一致、状态不可用、或连接被重置时返回 `null`，
 *   调用方提示「设备状态已变化，请重新选择设备。」并放弃本次绑定。
 */
export async function verifyDeviceEntities(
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
  if (!candidates.length) return []
  if (signal.aborted) return null
  const entityIds: string[] = candidates.map((entity) => entity.entityId)
  let stream: any
  let timeoutId: any
  let onAbort: any
  try {
    return await new Promise((resolve) => {
      onAbort = () => resolve(null)
      signal.addEventListener('abort', onAbort, { once: true })
      timeoutId = setTimeout(() => resolve(null), 3000)
      stream = createStream({
        onInvalidate: onAbort,
        onStates(states: Record<string, any>, source?: string, connected?: boolean) {
          if (!Object.keys(states).length) return
          if ((catalogSource || '') !== (source || '')) return onAbort()
          if (connected === false) return resolve(null)
          const verified: any[] = []
          for (const entity of candidates) {
            const entityId = entity.entityId
            const state = states[entityId]
            if (state?.haSource && state.haSource !== catalogSource) return resolve(null)
            if (!state || state.available === false || ['unknown', 'unavailable'].includes(state.state)) {
              return resolve(null)
            }
            verified.push({ ...entity, attributes: state.attributes || {} })
          }
          resolve(verified)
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
