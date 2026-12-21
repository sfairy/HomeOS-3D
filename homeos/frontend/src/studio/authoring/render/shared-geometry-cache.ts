/**
 * 共享几何缓存修剪（`studio-shared-geometry-cache`）。
 *
 * 编辑器会跨楼层/预览共享同一份几何体；离开的楼层不会立刻释放，
 * 这里按「未引用条目数 + 未引用字节数」双阈值回收，避免显存无限增长。
 */

/**
 * 修剪共享几何缓存（`studio-shared-geometry-cache`）。
 *
 * 支持两类特殊缓存条目：
 * - `members`：一条缓存记录拥有多份几何体（如地毯的 `{base, inset}`）；
 * - `derived`：场景里使用的是由缓存几何派生的拷贝（自然木语补 `nwLocal*` 属性），
 *   判定存活与统计显存时必须把派生几何一起算进来，否则会误删仍在用的源几何。
 *
 * 字节统计按底层 `ArrayBuffer` 去重：共享同一 buffer 的多个几何体只计一次，
 * 淘汰时仅在最后一个引用释放后才扣减。
 */

type SharedGeometryCacheStats = {
  unusedEntries: number
  unusedBytes: number
  evicted: number
}

type GeometryRecord = {
  key: any
  owned: any[]
  storage: Set<ArrayBufferLike>
}

type SharedGeometryTrimOptions = {
  maxUnusedEntries?: number
  maxUnusedBytes?: number
  members?: (entry: any) => any[]
  derived?: (geometry: any) => any
}

/** 收集一条缓存记录真正拥有的几何体（默认就是条目本身）。 */
function geometryMembersOf(entry: any, members?: (entry: any) => any[]): any[] {
  if (!entry) return []
  if (!members) return [entry]
  const result = members(entry)
  return Array.isArray(result) ? result.filter(Boolean) : result ? [result] : []
}

/** 收集几何体引用的全部底层 buffer（索引 + 所有属性）。 */
function geometryStorageBuffers(geometries: any[]): Set<ArrayBufferLike> {
  const storage = new Set<ArrayBufferLike>()
  for (const geometry of geometries) {
    for (const attribute of [geometry?.index, ...Object.values(geometry?.attributes || {})]) {
      const attr = attribute as any
      const buffer = (attr?.data ?? attr)?.array?.buffer
      if (buffer) storage.add(buffer)
    }
  }
  return storage
}

/**
 * 修剪共享几何缓存。
 *
 * @param cache            `Map<key, geometry>`（或 `{base, inset}` 等聚合记录）
 * @param sceneRoots       当前仍在用的场景根；其子树里的几何体一律保留
 * @param maxUnusedEntries 允许保留的未引用条目数（默认 32）
 * @param maxUnusedBytes   允许保留的未引用字节数（默认 2 MiB）
 * @param members          把单条缓存记录拆成其拥有的几何体列表
 * @param derived          由缓存几何派生出的几何体；场景引用派生体时保留源几何
 */
export function trimSharedGeometryCache(
  cache: Map<any, any>,
  sceneRoots: any[],
  { maxUnusedEntries = 32, maxUnusedBytes = 2 * 1024 * 1024, members, derived }: SharedGeometryTrimOptions = {},
): SharedGeometryCacheStats {
  const liveGeometrySet = new Set<any>(),
    visitedNodeSet = new Set<any>()
  for (const sceneRoot of sceneRoots) {
    if (!sceneRoot || visitedNodeSet.has(sceneRoot)) continue
    sceneRoot.traverse((sceneNode: any) => {
      visitedNodeSet.add(sceneNode)
      sceneNode.geometry && liveGeometrySet.add(sceneNode.geometry)
    })
  }

  const unusedRecords: GeometryRecord[] = [],
    ownedReferenceCount = new Map<any, number>(),
    storageReferenceCount = new Map<ArrayBufferLike, number>()
  let unusedBytes = 0
  for (const [cacheKey, entry] of cache) {
    const ownedGeometryList = geometryMembersOf(entry, members),
      derivedGeometryList = derived ? ownedGeometryList.map((geometry) => derived(geometry)).filter(Boolean) : [],
      allGeometryList = derivedGeometryList.length ? ownedGeometryList.concat(derivedGeometryList) : ownedGeometryList
    for (const ownedGeometry of ownedGeometryList)
      ownedReferenceCount.set(ownedGeometry, (ownedReferenceCount.get(ownedGeometry) || 0) + 1)
    if (allGeometryList.some((geometry) => liveGeometrySet.has(geometry))) continue
    const storageBuffers = geometryStorageBuffers(allGeometryList)
    for (const storageBuffer of storageBuffers) {
      const existingCount = storageReferenceCount.get(storageBuffer) || 0
      if (!existingCount) unusedBytes += storageBuffer.byteLength
      storageReferenceCount.set(storageBuffer, existingCount + 1)
    }
    unusedRecords.push({ key: cacheKey, owned: ownedGeometryList, storage: storageBuffers })
  }

  let unusedEntries = unusedRecords.length,
    evicted = 0
  for (const record of unusedRecords) {
    if (unusedEntries <= maxUnusedEntries && unusedBytes <= maxUnusedBytes) break
    cache.delete(record.key)
    unusedEntries -= 1
    evicted += 1
    for (const storageBuffer of record.storage) {
      const remainingCount = (storageReferenceCount.get(storageBuffer) || 0) - 1
      storageReferenceCount.set(storageBuffer, remainingCount)
      if (!remainingCount) unusedBytes -= storageBuffer.byteLength
    }
    for (const ownedGeometry of record.owned) {
      const remainingCount = (ownedReferenceCount.get(ownedGeometry) || 0) - 1
      ownedReferenceCount.set(ownedGeometry, remainingCount)
      if (!remainingCount) ownedGeometry?.dispose?.()
    }
  }
  return { unusedEntries, unusedBytes, evicted }
}

/**
 * 修剪「按规格共享」的材质缓存（`Map<key, material>`）。
 *
 * 与几何版同一套规则：**只淘汰当前场景没有引用到的条目**。材质对象本身只有几百字节，
 * 真正的成本是渲染器里的 program —— 淘汰时 `dispose()` 才能把 program 引用还回去。
 *
 * 为什么必须有上限：`textureCacheByKey` / `materialCacheByKey` 的 key 是「颜色 + 粗糙度 +
 * 透明度 …」的完整签名，同一实例里反复改墙色 / 换地毯会持续铸造新 key，而
 * `disposeObjectTree` 刻意跳过带 `architectureShared*` / `rugShared*` 标记的资源 ——
 * 也就是说这两张表在单次长编辑里只增不减。
 */
type SceneTraversableNode = {
  material?: unknown
  traverse(visit: (node: SceneTraversableNode) => void): void
}

type DisposableMaterial = { dispose?: () => void }

export function trimSharedMaterialCache(
  cache: Map<unknown, unknown>,
  sceneRoots: unknown[],
  { maxUnusedEntries = 64 } = {},
): { unusedEntries: number; evicted: number } {
  const liveMaterialSet = new Set<unknown>(),
    visitedNodeSet = new Set<unknown>()
  for (const sceneRoot of sceneRoots) {
    if (!sceneRoot || visitedNodeSet.has(sceneRoot)) continue
    ;(sceneRoot as SceneTraversableNode).traverse((sceneNode) => {
      visitedNodeSet.add(sceneNode)
      const nodeMaterials = Array.isArray(sceneNode.material)
        ? sceneNode.material
        : sceneNode.material
          ? [sceneNode.material]
          : []
      for (const nodeMaterial of nodeMaterials) if (nodeMaterial) liveMaterialSet.add(nodeMaterial)
    })
  }

  let unusedEntries = 0,
    evicted = 0
  for (const [cacheKey, material] of cache) {
    if (!material || liveMaterialSet.has(material)) continue
    if (unusedEntries < maxUnusedEntries) {
      unusedEntries += 1
      continue
    }
    cache.delete(cacheKey)
    ;(material as DisposableMaterial).dispose?.()
    evicted += 1
  }
  return { unusedEntries, evicted }
}
