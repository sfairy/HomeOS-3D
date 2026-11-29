let cachedSearch: string | null = null
let cachedParams: URLSearchParams = new URLSearchParams()

function currentParams(): URLSearchParams {
  let search = ''
  try {
    search = globalThis.location?.search || ''
  } catch {
    /* 非浏览器环境按无查询串处理 */
  }
  if (search !== cachedSearch) {
    cachedSearch = search
    cachedParams = new URLSearchParams(search)
  }
  return cachedParams
}

/** 读取单个开关原值；不存在时为 null。 */
export function urlFlag(name: string): string | null {
  return currentParams().get(name)
}

/** `?performance-diagnostics=1`。 */
export function isPerformanceDiagnostics(): boolean {
  return urlFlag('performance-diagnostics') === '1'
}
