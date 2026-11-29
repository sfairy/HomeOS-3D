/** 端口表：键为语义名，值为 `{ port, bind, project, role }`。 */
const PORTS = {
  /** 主应用 API（uvicorn），源码态与容器内一致。 */
  appApi: { port: 8801, project: 'homeos', role: 'dev', description: '主应用 API' },
  /** 授权商店 API，源码态与容器内一致。 */
  storeApi: { port: 8802, project: 'homeos-store', role: 'dev', description: '授权商店 API' },
  /** 主应用镜像内置反代（Caddy → 127.0.0.1:8801）。 */
  appProxy: { port: 8803, project: 'homeos', role: 'proxy', description: '主应用内置反代' },
  /** 源码态主应用 Vite（HMR）。 */
  viteApp: { port: 8805, project: 'homeos', role: 'dev', description: '主应用 Vite' },
  /** 源码态商店 Vite（HMR）。 */
  viteStore: { port: 8806, project: 'homeos-store', role: 'dev', description: '授权商店 Vite' },
  /** 调试器端口（仅 `--debug`；与 uvicorn 端口错开，IDE attach 用）。 */
  debugApp: { port: 8811, project: 'homeos', role: 'debug', description: '主应用调试器' },
  debugStore: { port: 8812, project: 'homeos-store', role: 'debug', description: '授权商店调试器' },
}

/** 取端口号（写 `PORTS.appApi.port` 太啰嗦时用）。 */
export function port(name) {
  const entry = PORTS[name]
  if (!entry) throw new Error(`未登记的端口名：${name}`)
  return entry.port
}

/** 按**键名**列出 `[端口, 说明]`（启动器要的三组清单，刻意显式而非按描述文本筛）。 */
function portListOf(names) {
  return names
    .map((name) => {
      const entry = PORTS[name]
      if (!entry) throw new Error(`未登记的端口名：${name}`)
      return [String(entry.port), entry.description]
    })
    .sort((a, b) => Number(a[0]) - Number(b[0]))
}

/** 启动器预检/打印用的三组清单（缺一个都要显式改这里，而不是靠描述文本匹配）。 */
export const BACKEND_PORT_LIST = portListOf(['appApi', 'storeApi'])
export const FRONTEND_PORT_LIST = portListOf(['viteApp', 'viteStore'])
export const DEBUG_PORT_LIST = portListOf(['debugApp', 'debugStore'])

export async function waitForPort(portNumber, options = {}) {
  const { timeoutMs = 15_000, intervalMs = 100, host = '127.0.0.1', shouldStop } = options
  const net = await import('node:net')
  const deadline = Date.now() + timeoutMs
  const probe = () =>
    new Promise((resolve) => {
      const socket = net.connect({ host, port: Number(portNumber) })
      const finish = (value) => {
        socket.destroy()
        resolve(value)
      }
      socket.setTimeout(Math.max(intervalMs, 200))
      socket.once('connect', () => finish(true))
      socket.once('timeout', () => finish(false))
      socket.once('error', () => finish(false))
    })

  for (;;) {
    if (await probe()) return true
    if (shouldStop?.()) return false
    if (Date.now() >= deadline) return false
    await new Promise((resolve) => setTimeout(resolve, intervalMs))
  }
}
