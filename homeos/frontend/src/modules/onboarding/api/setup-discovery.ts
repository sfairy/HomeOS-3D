/** 首装向导：局域网 Home Assistant 发现 API 封装。 */
import { apiGet, apiPost, type ApiRequestConfig } from '@/core/http/index'

/** 可扫描的本机私网网段。 */
export interface SetupDiscoverySubnet {
  subnet: string
  interface: string
  address: string
  isBridgeOrVirtual: boolean
}

/** GET /setup/discovery/subnets 响应。 */
export interface SetupDiscoverySubnetsResponse {
  subnets: SetupDiscoverySubnet[]
  isBridgeOnly: boolean
  bridgeWarning?: string | null
}

/** 发现到的 Home Assistant 候选实例。 */
export interface SetupDiscoveryInstance {
  host: string
  port: number
  version?: string | null
  locationName?: string | null
  source?: string | null
}

/** GET /setup/discovery/homeassistant 响应（非 SSE 一次性返回）。 */
export interface SetupDiscoveryScanResponse {
  success: boolean
  total: number
  instances: SetupDiscoveryInstance[]
}

/** POST /setup/discovery/homeassistant/test-and-sync 响应。 */
export interface SetupDiscoverySyncResponse {
  success: boolean
  saved: boolean
  baseUrl: string
  message?: string
  [key: string]: unknown
}

export function fetchSetupDiscoverySubnets(config?: ApiRequestConfig) {
  return apiGet<SetupDiscoverySubnetsResponse>('/setup/discovery/subnets', config)
}

export function discoverHomeAssistant(
  params: { subnet?: string; scanId?: string; force?: boolean } = {},
  config?: ApiRequestConfig,
) {
  return apiGet<SetupDiscoveryScanResponse>('/setup/discovery/homeassistant', {
    timeout: 40_000,
    dedupe: false,
    ...config,
    params: {
      ...config?.params,
      ...(params.subnet ? { subnet: params.subnet } : {}),
      ...(params.scanId ? { scanId: params.scanId } : {}),
      ...(params.force ? { force: '1' } : {}),
    },
  })
}

export function cancelHomeAssistantDiscovery(scanId: string, config?: ApiRequestConfig) {
  return apiPost<{ ok: boolean; cancelled: boolean }>('/setup/discovery/homeassistant/cancel', { scanId }, config)
}

export function testAndSyncHomeAssistant(
  payload: { baseUrl: string; accessToken?: string; name?: string; verifyTls?: boolean },
  config?: ApiRequestConfig,
) {
  return apiPost<SetupDiscoverySyncResponse>('/setup/discovery/homeassistant/test-and-sync', payload, config)
}
