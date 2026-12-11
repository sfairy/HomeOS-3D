/**
 * 首装向导：局域网 Home Assistant 发现 API。
 *
 * 扫描是 SSE（逐条候选），所以不用 axios 客户端：用原生 `fetch` 读流，
 * 鉴权仍走 Cookie（与 axios 客户端同源）。取消按钮打 `POST .../cancel`，
 * 按 `scanId` 隔离 —— 一个标签页取消不会影响另一个。
 */
import { apiGet, apiPost } from '../../kernel/http/index'

/** 本机一条可扫描网段。 */
export interface HaDiscoverySubnet {
  subnet: string
  interface: string
  address: string
  isBridgeOrVirtual: boolean
}

/** 网段列表与 Docker Bridge 提示。 */
export interface HaDiscoverySubnets {
  subnets: HaDiscoverySubnet[]
  isBridgeOnly: boolean
  bridgeWarning: string | null
}

/** 发现到的 HA 实例。 */
export interface HaCandidate {
  host: string
  port: number
  version: string | null
  locationName: string | null
  source: 'mdns' | 'scan'
}

/** 读本机网段（含虚拟网卡标记）。 */
export function fetchDiscoverySubnets() {
  return apiGet<HaDiscoverySubnets>('/setup/discovery/subnets')
}

/** 取消进行中的扫描。 */
export function cancelDiscoveryScan(scanId: string) {
  return apiPost<{ ok: boolean; cancelled: boolean }>('/setup/discovery/homeassistant/cancel', { scanId })
}

/** 用发现的地址探测；带令牌时后端直接复用「保存 HA 连接」链路。 */
export function testAndSyncDiscovery(input: {
  baseUrl: string
  accessToken?: string
  name?: string
  verifyTls?: boolean
}) {
  return apiPost<{ success: boolean; saved: boolean; baseUrl: string; message?: string }>(
    '/setup/discovery/homeassistant/test-and-sync',
    input,
  )
}

/** 生成一次扫描 id：取消接口必须拿到同一个值。 */
export function newScanId(): string {
  const cryptoObj = globalThis.crypto
  if (cryptoObj && typeof cryptoObj.randomUUID === 'function') return cryptoObj.randomUUID()
  return `scan-${Date.now()}-${Math.random().toString(16).slice(2, 10)}`
}

/**
 * 扫描 HA（SSE 渐进回调）。
 *
 * @param options.scanId 取消用的会话 id
 * @param options.subnet 只扫某个网段（缺省自动）
 * @param options.force 跳过 60 秒结果缓存
 * @param onCandidate 每发现一台回调一次
 * @returns 全部候选（含去重后的最终列表）
 */
export async function scanHomeAssistant(
  options: { scanId: string; subnet?: string; force?: boolean },
  onCandidate?: (candidate: HaCandidate) => void,
): Promise<HaCandidate[]> {
  const params = new URLSearchParams({ format: 'sse', scanId: options.scanId })
  if (options.subnet) params.set('subnet', options.subnet)
  if (options.force) params.set('force', '1')
  const response = await fetch(`/api/v1/setup/discovery/homeassistant?${params.toString()}`, {
    method: 'GET',
    credentials: 'include',
    headers: { Accept: 'text/event-stream' },
  })
  if (!response.ok || !response.body) {
    throw new Error(`扫描请求失败（HTTP ${response.status}）`)
  }
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  let instances: HaCandidate[] = []
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    buffer += decoder.decode(value, { stream: true })
    // SSE 以空行分帧；'\r\n\r\n' 与 '\n\n' 都按帧尾处理
    let index = buffer.search(/\r?\n\r?\n/)
    while (index >= 0) {
      const frame = buffer.slice(0, index)
      buffer = buffer.slice(index + (buffer[index] === '\r' ? 4 : 2))
      handleFrame(frame, onCandidate, (list) => {
        instances = list
      })
      index = buffer.search(/\r?\n\r?\n/)
    }
  }
  return instances
}

function handleFrame(
  frame: string,
  onCandidate: ((candidate: HaCandidate) => void) | undefined,
  setInstances: (list: HaCandidate[]) => void,
) {
  let event = 'message'
  const dataLines: string[] = []
  for (const line of frame.split(/\r?\n/)) {
    if (line.startsWith('event:')) event = line.slice(6).trim()
    else if (line.startsWith('data:')) dataLines.push(line.slice(5).trim())
  }
  if (!dataLines.length) return
  let payload: unknown
  try {
    payload = JSON.parse(dataLines.join('\n'))
  } catch {
    return
  }
  if (event === 'candidate' && payload && typeof payload === 'object') {
    onCandidate?.(payload as HaCandidate)
    return
  }
  if (event === 'done' && payload && typeof payload === 'object') {
    const list = (payload as { instances?: unknown }).instances
    if (Array.isArray(list)) setInstances(list as HaCandidate[])
    return
  }
  if (event === 'error' && payload && typeof payload === 'object') {
    const message = String((payload as { message?: unknown }).message || '扫描异常')
    throw new Error(message)
  }
}
