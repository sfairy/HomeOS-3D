/**
 * HA 实体目录严格分页读取（上游 `ha-entity-catalog.js`）。
 *
 * 校验 `total/limit/offset/items` 的合法性与实体去重，并在跨页时比对
 * `catalogSource` / `catalogRevision` / `viewerScopeRevision` 快照：
 * 目录在翻页途中变化时抛出带 code 的错误，由调用方重试。
 */
export type EntityCatalogPage = {
  items?: unknown
  total?: unknown
  limit?: unknown
  offset?: unknown
  catalogSource?: unknown
  catalogRevision?: unknown
  viewerScopeRevision?: unknown
}

export class EntityCatalogError extends Error {
  code: string
  constructor(code: string, message: string) {
    super(message)
    this.name = 'EntityCatalogError'
    this.code = code
  }
}

const isNonNegativeInteger = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= 0

export async function readHAEntityCatalog(
  fetchPage: (limit: number, offset: number) => Promise<EntityCatalogPage | null | undefined>,
  options: { pageSize?: number; maxPages?: number } = {},
): Promise<any[]> {
  const pageSize = Math.max(1, Math.floor(options.pageSize || 500))
  const maxPages = Math.max(1, Math.floor(options.maxPages || 200))
  const entities: any[] = []
  const seen = new Set<string>()
  let offset = 0
  let total: number | null = null
  let snapshot: { source: unknown; revision: unknown; scope: unknown } | null = null
  let completed = false
  for (let pageIndex = 0; pageIndex < maxPages; pageIndex += 1) {
    const page = await fetchPage(pageSize, offset)
    if (!page || typeof page !== 'object') {
      throw new EntityCatalogError('HA_CATALOG_INVALID', '实体目录响应无效。')
    }
    if (!Array.isArray(page.items)) {
      throw new EntityCatalogError('HA_CATALOG_INVALID', '实体目录条目无效。')
    }
    const limit = page.limit === undefined ? pageSize : page.limit
    const pageOffset = page.offset === undefined ? offset : page.offset
    if (!isNonNegativeInteger(limit) || limit <= 0 || !isNonNegativeInteger(pageOffset) || pageOffset !== offset) {
      throw new EntityCatalogError('HA_CATALOG_INVALID', '实体目录分页参数无效。')
    }
    const pageTotal = page.total === undefined ? null : page.total
    if (pageTotal !== null && (!isNonNegativeInteger(pageTotal) || (total !== null && pageTotal !== total))) {
      throw new EntityCatalogError('HA_CATALOG_CHANGED', '目录已更新，请稍后重试。')
    }
    if (pageTotal !== null) total = pageTotal
    const current = {
      source: page.catalogSource,
      revision: page.catalogRevision,
      scope: page.viewerScopeRevision,
    }
    if (snapshot === null) {
      snapshot = current
    } else if (
      current.source !== snapshot.source ||
      current.revision !== snapshot.revision ||
      current.scope !== snapshot.scope
    ) {
      throw new EntityCatalogError(
        current.source !== snapshot.source ? 'HA_SOURCE_CHANGED' : 'HA_CATALOG_CHANGED',
        current.source !== snapshot.source ? '来源已变化，请稍后重试。' : '目录已更新，请稍后重试。',
      )
    }
    for (const item of page.items) {
      const entityId = item && typeof item === 'object' ? (item as any).entityId : undefined
      if (typeof entityId !== 'string' || !entityId.trim()) {
        throw new EntityCatalogError('HA_CATALOG_INVALID', '实体目录包含无效实体。')
      }
      if (seen.has(entityId)) continue
      seen.add(entityId)
      entities.push(item)
    }
    offset += page.items.length
    if (page.items.length === 0 || page.items.length < limit) {
      if (total !== null && offset < total) {
        throw new EntityCatalogError('HA_CATALOG_CHANGED', '目录已更新，请稍后重试。')
      }
      completed = true
      break
    }
    if (total !== null && offset >= total) {
      completed = true
      break
    }
  }
  if (!completed) {
    throw new EntityCatalogError('HA_CATALOG_INVALID', '实体目录分页超出上限。')
  }
  return entities
}
