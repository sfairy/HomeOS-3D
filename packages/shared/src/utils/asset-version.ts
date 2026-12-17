/**
 * 稳定静态资源的逐文件内容版本（`?v=<16 位内容哈希>`）。
 *
 * 构建期（`ops/vite/resource-version.ts`）给每个非哈希资源算内容哈希，并在外壳 HTML 里
 * 输出 `<meta name="homeos-asset-hashes" content="...">`（URL 路径 → 文件哈希）。
 * 主应用与授权商店共用同一份读取 / 拼接实现：运行时挂 `<link>`、设置 manifest、
 * 动态 import 都从这里取目标文件自己的哈希，保证「外壳预装的 URL」「运行时新挂的 URL」
 * 「后端拼出来的 URL」逐字一致。
 */
const ASSET_HASH_META_NAME = 'homeos-asset-hashes'
const ASSET_HASH_PATTERN = /^[0-9a-f]{16}$/

let assetHashTable: Record<string, string> | null | undefined

/** 去掉 URL 上的 query / fragment，只留路径。 */
export function stripAssetUrlSuffix(url: string): string {
  const cut = url.search(/[?#]/)
  return cut === -1 ? url : url.slice(0, cut)
}

function readAssetHashTable(): Record<string, string> | null {
  if (assetHashTable !== undefined) return assetHashTable
  if (typeof document === 'undefined') {
    assetHashTable = null
    return null
  }
  const content = document
    .querySelector<HTMLMetaElement>(`meta[name="${ASSET_HASH_META_NAME}"]`)
    ?.getAttribute('content')
  if (!content) {
    assetHashTable = null
    return null
  }
  try {
    const parsed = JSON.parse(content) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      assetHashTable = null
      return null
    }
    const normalized: Record<string, string> = {}
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (key.startsWith('/') && typeof value === 'string' && ASSET_HASH_PATTERN.test(value)) {
        normalized[key] = value
      }
    }
    assetHashTable = normalized
    return assetHashTable
  } catch {
    assetHashTable = null
    return null
  }
}

/** 测试用：清掉已经解析的 meta 表缓存。 */
export function resetAssetRevisionCache(): void {
  assetHashTable = undefined
}

/** 目标稳定资源自己的构建期内容哈希；没有 meta 表时返回 `null`。 */
export function assetVersionFor(urlPath: string): string | null {
  const table = readAssetHashTable()
  if (!table) return null
  return table[stripAssetUrlSuffix(urlPath)] ?? null
}

/**
 * 当前外壳的版本查询串（形如 `?v=<hash>`），拿不到就返回空串。
 *
 * 仅作没有 `homeos-asset-hashes` meta 的旧外壳兜底；主应用与商店的外壳都由
 * `resource-version` 注入 meta，正常路径不会走到这里。
 */
function shellRevisionQuery(): string {
  if (typeof document === 'undefined' || !document.head) return ''
  for (const linkElement of document.head.querySelectorAll<HTMLLinkElement>('link[href]')) {
    const href = linkElement.getAttribute('href') || ''
    const queryIndex = href.indexOf('?')
    if (queryIndex !== -1 && /(?:^|[?&])v=/.test(href.slice(queryIndex))) return href.slice(queryIndex)
  }
  return ''
}

/** 给稳定资源 URL 补上逐文件内容版本，同时保留/替换 `retry` 序号。 */
export function versionedAssetUrl(url: string, retryAttempt = 0): string {
  const hashIndex = url.indexOf('#')
  const base = hashIndex === -1 ? url : url.slice(0, hashIndex)
  const fragment = hashIndex === -1 ? '' : url.slice(hashIndex)
  const queryIndex = base.indexOf('?')
  const pathPart = queryIndex === -1 ? base : base.slice(0, queryIndex)
  const params = new URLSearchParams(queryIndex === -1 ? '' : base.slice(queryIndex + 1))
  const version = assetVersionFor(pathPart)
  if (version) {
    params.set('v', version)
  } else if (pathPart.startsWith('/')) {
    const fallback = new URLSearchParams(shellRevisionQuery().replace(/^\?/, ''))
    for (const [key, value] of fallback) {
      if (key === 'v' && !params.has('v')) params.set('v', value)
    }
  }
  if (retryAttempt > 0) params.set('retry', String(retryAttempt))
  else params.delete('retry')
  const serialized = params.toString()
  return `${pathPart}${serialized ? `?${serialized}` : ''}${fragment}`
}
