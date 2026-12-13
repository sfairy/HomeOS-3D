/** IndexedDB 持久缓存的公共件：诊断日志 + 带超时的一次性任务。 */

/** URL 上是否带了 `?performance-diagnostics=1`。 */
function cacheDiagnosticsEnabled(env: any) {
  return new URLSearchParams(env.location?.search || '').get('performance-diagnostics') === '1'
}

/** 生成 `log(event)`：仅在诊断开关打开时打印 `[prefix]` 与当前 stats 快照。 */
function createCacheLogger(env: any, prefix: any, stats: any) {
  const isEnabled = cacheDiagnosticsEnabled(env)
  return (event: any) => {
    isEnabled &&
      env.console?.info(
        prefix,
        JSON.stringify({
          event: event,
          ...stats,
        }),
      )
  }
}

/** 跑一次性任务并加超时：任务用 `settle(result)` 交付结果； */
function executeTaskWithTimeout(env: any, task: any, { duration, onTimeout }: any) {
  return new Promise((resolve) => {
    let isSettled = false
    const settle = (result: any) => {
        isSettled || ((isSettled = true), env.clearTimeout(timerId), resolve(result))
      },
      timerId = env.setTimeout(() => {
        onTimeout?.(), settle(null)
      }, duration)
    try {
      task(settle)
    } catch {
      settle(null)
    }
  })
}

/** 缓存库的固定仓库名：`scenes` 存条目本体，`metadata` 存淘汰所需的占用信息。 */
const CACHE_RECORD_STORE = 'scenes'
const CACHE_METADATA_STORE = 'metadata'

/**
 * 读回持久缓存并把条目交给 `restore` 还原。
 *
 * 三处缓存的 preload 前置步骤逐句相同：打开库、两次可用性判定、按版本与 TTL 读条目。
 * 两次判定都不能省：第一次挡住库不可用，第二次挡住 await 期间被 dispose 的情况。
 */
async function preloadCacheEntries({
  openDatabase,
  isAvailable,
  storageKey,
  version,
  maxAgeMs,
  runWithTimeout,
  restore,
}: any): Promise<void> {
  const openedDatabase = await openDatabase()
  if (!openedDatabase || !isAvailable()) return
  const storedEntries = await readCacheEntries(openedDatabase, { storageKey, version, maxAgeMs }, runWithTimeout)
  if (!isAvailable() || !storedEntries) return
  restore(storedEntries)
}

/**
 * 读取并校验一条持久缓存记录，返回条目数组；不合法返回 null。
 *
 * `maxAgeMs > 0` 时才校验 `created` 的有限性与时效，`0` 表示不设 TTL
 * （几何缓存只按条数/字节淘汰，不按时间过期）。
 */
function readCacheEntries(
  database: any,
  { storageKey, version, maxAgeMs = 0 }: any,
  runWithTimeout: any,
): Promise<any[] | null> {
  return runWithTimeout((settleRead: any) => {
    const readTransaction = database.transaction(CACHE_RECORD_STORE, 'readonly'),
      readRequest = readTransaction.objectStore(CACHE_RECORD_STORE).get(storageKey)
    ;(readRequest.onsuccess = () => {
      const storedRecord = readRequest.result
      const isFresh =
        maxAgeMs > 0 ? Number.isFinite(storedRecord?.created) && !(Date.now() - storedRecord.created > maxAgeMs) : true
      const isValid =
        !!storedRecord &&
        storedRecord.key === storageKey &&
        storedRecord.version === version &&
        isFresh &&
        Array.isArray(storedRecord.entries)
      settleRead(isValid ? storedRecord.entries : null)
    }),
      (readRequest.onerror = readTransaction.onabort = () => settleRead(null))
  })
}

/**
 * 选出应被淘汰的记录键：按 `created` 升序，直到条数与总字节都不超限。
 *
 * 纯函数，便于在不依赖 IndexedDB 的情况下断言边界（空表、刚好等于上限、全部超限）。
 */
function selectEvictions(records: any[], { maxEntries, maxBytes }: any): string[] {
  const sorted = [...records].sort((left, right) => left.created - right.created)
  let persistedBytes = sorted.reduce((byteSum, record) => byteSum + record.bytes, 0),
    persistedCount = sorted.length
  const evicted: string[] = []
  for (const record of sorted) {
    if (persistedCount <= maxEntries && persistedBytes <= maxBytes) break
    evicted.push(record.key)
    persistedBytes -= record.bytes
    persistedCount--
  }
  return evicted
}

/**
 * 写入一条持久缓存记录并在同一事务内按条数/字节上限淘汰最旧记录。
 *
 * 返回 `Promise<boolean>`：事务 complete 为 true，abort/error 为 false。
 */
function writeCacheRecord(
  database: any,
  { storageKey, version, bytes, entries, maxEntries, maxBytes }: any,
  runWithTimeout: any,
): Promise<boolean> {
  const storedRecord = { key: storageKey, version, created: Date.now(), bytes, entries }
  return runWithTimeout((settleWrite: any) => {
    const writeTransaction = database.transaction([CACHE_RECORD_STORE, CACHE_METADATA_STORE], 'readwrite')
    ;(writeTransaction.oncomplete = () => settleWrite(true)),
      (writeTransaction.onabort = writeTransaction.onerror = () => settleWrite(false)),
      writeTransaction.objectStore(CACHE_RECORD_STORE).put(storedRecord)
    const metadataStore = writeTransaction.objectStore(CACHE_METADATA_STORE)
    metadataStore.put({
      key: storageKey,
      bytes,
      created: storedRecord.created,
    })
    const getAllRequest = metadataStore.getAll()
    getAllRequest.onsuccess = () => {
      for (const key of selectEvictions(getAllRequest.result, { maxEntries, maxBytes })) {
        writeTransaction.objectStore(CACHE_RECORD_STORE).delete(key)
        metadataStore.delete(key)
      }
    }
  })
}

/**
 * 把读回的条目对 `[key, value]` 还原进内存缓存。
 *
 * 两处（接触阴影 / 地面反射）的还原循环逐句相同：跳过形状不合法与已存在的条目，
 * `store` 返回 false 或抛异常都记一次 fallback。`hasEntry` 由调用方组合
 * 「内存已缓存」与「本批次已入队」两个条件。
 */
function restoreCacheEntries(entries: any[], { maxEntries, hasEntry, store, onFallback }: any): void {
  for (const entry of entries.slice(0, maxEntries)) {
    if (!Array.isArray(entry) || entry.length !== 2 || hasEntry(entry[0])) continue
    try {
      if (!store(entry[0], entry[1])) onFallback()
    } catch {
      onFallback()
    }
  }
}

/** 几何/中间结果持久缓存：把可复用的几何（墙 union、楼板开洞、家具批量网格等）落盘，热启动时直接取回。 */
const GEOMETRY_CACHE_VERSION = '20261202-v1'
const MAX_ENTRY_BYTES = 8388608,
  MAX_ENTRY_COUNT = 1024,
  MAX_PERSISTED_BYTES = 33554432,
  MAX_PERSISTED_ENTRIES = 8,
  MAX_KEY_LENGTH = 131072

/** 点是有限数、环至少 3 个点，才算合法的几何轮廓。 */
export function validGeometryLoops(loops: any) {
  return (
    Array.isArray(loops) &&
    loops.every(
      (loop) =>
        Array.isArray(loop) &&
        loop.length >= 3 &&
        loop.every((point) => Number.isFinite(point?.x) && Number.isFinite(point?.y)),
    )
  )
}
function packGeometry(geometry: any) {
  if (geometry.isInstancedBufferGeometry || Object.keys(geometry.morphAttributes).length)
    throw Error('Unsupported geometry')
  const packAttribute = (attribute: any) => {
    if (
      attribute.isInterleavedBufferAttribute ||
      attribute.isInstancedBufferAttribute ||
      attribute.isFloat16BufferAttribute
    )
      throw Error('Unsupported attribute')
    return {
      array: attribute.array.slice(),
      itemSize: attribute.itemSize,
      normalized: attribute.normalized,
      name: attribute.name,
      usage: attribute.usage,
    }
  }
  return {
    attributes: Object.fromEntries(
      Object.entries(geometry.attributes).map(([name, attribute]) => [name, packAttribute(attribute)]),
    ),
    index: geometry.index ? packAttribute(geometry.index) : null,
    groups: geometry.groups.map((group: any) => ({
      ...group,
    })),
    drawRange: {
      ...geometry.drawRange,
    },
    box: geometry.boundingBox ? [geometry.boundingBox.min.toArray(), geometry.boundingBox.max.toArray()] : null,
    sphere: geometry.boundingSphere ? [geometry.boundingSphere.center.toArray(), geometry.boundingSphere.radius] : null,
  }
}
function packedGeometryBytes(packedGeometry: any) {
  return Object.values(packedGeometry.attributes as Record<string, any>).reduce(
    (byteSum, attribute) => byteSum + attribute.array.byteLength,
    packedGeometry.index?.array.byteLength || 0,
  )
}
function unpackGeometry(three: any, packedGeometry: any) {
  const geometry = new three.BufferGeometry(),
    unpackAttribute = (packedAttribute: any) => {
      if (
        !ArrayBuffer.isView(packedAttribute.array) ||
        packedAttribute.array instanceof DataView ||
        !Number.isInteger(packedAttribute.itemSize) ||
        packedAttribute.itemSize < 1 ||
        packedAttribute.itemSize > 4 ||
        packedAttribute.array.length % packedAttribute.itemSize
      )
        throw Error('Invalid geometry')
      const attribute = new three.BufferAttribute(
        packedAttribute.array.slice(),
        packedAttribute.itemSize,
        packedAttribute.normalized,
      )
      return ((attribute.name = packedAttribute.name || ''), attribute.setUsage(packedAttribute.usage), attribute)
    }
  try {
    for (const [attributeName, packedAttribute] of Object.entries(packedGeometry.attributes))
      geometry.setAttribute(attributeName, unpackAttribute(packedAttribute))
    if (!geometry.attributes.position) throw Error('Missing positions')
    packedGeometry.index && geometry.setIndex(unpackAttribute(packedGeometry.index))
    for (const group of packedGeometry.groups) geometry.addGroup(group.start, group.count, group.materialIndex)
    return (
      geometry.setDrawRange(packedGeometry.drawRange.start, packedGeometry.drawRange.count),
      packedGeometry.box &&
        (geometry.boundingBox = new three.Box3(
          new three.Vector3().fromArray(packedGeometry.box[0]),
          new three.Vector3().fromArray(packedGeometry.box[1]),
        )),
      packedGeometry.sphere &&
        (geometry.boundingSphere = new three.Sphere(
          new three.Vector3().fromArray(packedGeometry.sphere[0]),
          packedGeometry.sphere[1],
        )),
      geometry
    )
  } catch (unpackError: any) {
    throw (geometry.dispose(), unpackError)
  }
}
export function createGeometryPersistentCache({ env: env = globalThis, key: key = '' } = {}) {
  const entryByKey = new Map(),
    storageKey = key ? JSON.stringify([GEOMETRY_CACHE_VERSION, key]) : ''
  let openPromise,
    cachedConnection: any,
    isDisposed = false,
    hasOpenFailed = false,
    totalBytes = 0,
    hasDirtyEntries = false,
    hasPresented = false,
    idleHandle: any = null,
    preloadPromise,
    idleChain = Promise.resolve()
  const stats = {
      hits: 0,
      misses: 0,
      restores: 0,
      writes: 0,
      fallbacks: 0,
    },
    log = createCacheLogger(env, '[3D-geometry-cache]', stats),
    cloneValue = (value: any) => env.structuredClone(value),
    isAvailable = () => {
      try {
        return !!storageKey && !isDisposed && !hasOpenFailed && !!env.indexedDB && !!env.structuredClone
      } catch {
        return false
      }
    }
  function runWithTimeout(task: any, durationMs = 1500): Promise<any> {
    return executeTaskWithTimeout(env, task, {
      duration: durationMs,
      onTimeout: () => stats.fallbacks++,
    })
  }
  function openDatabase() {
    return isAvailable()
      ? ((openPromise ||= runWithTimeout((settleOpen: any) => {
          const openRequest = env.indexedDB.open('homeos-architecture-geometry', 1)
          ;(openRequest.onupgradeneeded = () => {
            openRequest.result.createObjectStore('scenes', {
              keyPath: 'key',
            }),
              openRequest.result.createObjectStore('metadata', {
                keyPath: 'key',
              })
          }),
            (openRequest.onerror = openRequest.onblocked =
              () => {
                ;(hasOpenFailed = true), settleOpen(null)
              }),
            (openRequest.onsuccess = () => {
              if (isDisposed || hasOpenFailed) {
                openRequest.result.close(), settleOpen(null)
                return
              }
              ;(cachedConnection = openRequest.result),
                (cachedConnection.onversionchange = disposeCache),
                settleOpen(cachedConnection)
            })
        }, 1500)),
        openPromise)
      : Promise.resolve(null)
  }
  function deleteEntry(cacheKey: any) {
    const cachedEntry = entryByKey.get(cacheKey)
    cachedEntry && (totalBytes -= cachedEntry.bytes), entryByKey.delete(cacheKey)
  }
  function storeEntry(cacheKey: any, entry: any) {
    if (
      !(
        !Number.isFinite(entry.bytes) ||
        entry.bytes < 0 ||
        entry.bytes > MAX_ENTRY_BYTES ||
        cacheKey.length > MAX_KEY_LENGTH
      )
    ) {
      for (
        deleteEntry(cacheKey);
        entryByKey.size && (entryByKey.size >= MAX_ENTRY_COUNT || totalBytes + entry.bytes > MAX_ENTRY_BYTES);
      )
        deleteEntry(entryByKey.keys().next().value)
      entryByKey.set(cacheKey, entry), (totalBytes += entry.bytes)
    }
  }
  function preload() {
    return isAvailable()
      ? ((preloadPromise ||= (async () => {
          const openedDatabase = await openDatabase()
          if (!openedDatabase || !isAvailable()) return
          const storedEntries = await readCacheEntries(
            openedDatabase,
            { storageKey, version: GEOMETRY_CACHE_VERSION },
            runWithTimeout,
          )
          if (!isAvailable() || !storedEntries) return
          for (const [entryKey, entryData] of storedEntries.slice(0, MAX_ENTRY_COUNT))
            if (!(typeof entryKey != 'string' || entryByKey.has(entryKey)))
              try {
                const entryBytes =
                  entryKey.length * 2 +
                  (entryData.kind === 'geometry'
                    ? packedGeometryBytes(entryData.data)
                    : JSON.stringify(entryData.data).length * 2)
                storeEntry(entryKey, {
                  ...entryData,
                  bytes: entryBytes,
                })
              } catch {
                stats.fallbacks++
              }
          stats.restores++
        })().catch(() => {
          stats.fallbacks++
        })),
        preloadPromise)
      : Promise.resolve()
  }
  function schedulePersist() {
    if (!hasPresented || !hasDirtyEntries || !isAvailable() || idleHandle !== null) return
    const flushEntries = () => {
      ;(idleHandle = null),
        (idleChain = idleChain
          .then(async () => {
            const openedDatabase = await openDatabase()
            if (!openedDatabase || !isAvailable() || !hasDirtyEntries) return
            hasDirtyEntries = false
            ;(await writeCacheRecord(
              openedDatabase,
              {
                storageKey,
                version: GEOMETRY_CACHE_VERSION,
                bytes: totalBytes,
                entries: [...entryByKey],
                maxEntries: MAX_PERSISTED_ENTRIES,
                maxBytes: MAX_PERSISTED_BYTES,
              },
              runWithTimeout,
            ))
              ? stats.writes++
              : ((hasOpenFailed = true), stats.fallbacks++),
              log('stored')
          })
          .catch(() => {
            ;(hasOpenFailed = true), stats.fallbacks++
          }))
    }
    idleHandle = env.requestIdleCallback
      ? env.requestIdleCallback(flushEntries, {
          timeout: 3000,
        })
      : env.setTimeout(flushEntries, 250)
  }
  function resolveCachedValue(
    kind: any,
    primaryKey: any,
    secondaryKey: any,
    produce: any,
    serialize: any,
    deserialize: any,
  ) {
    if (!isAvailable()) return produce()
    let cacheKey
    try {
      cacheKey = JSON.stringify([kind, primaryKey, secondaryKey])
    } catch {
      return produce()
    }
    const cachedEntry = entryByKey.get(cacheKey)
    if (cachedEntry)
      try {
        const restoredValue = deserialize(cachedEntry.data)
        return (stats.hits++, restoredValue)
      } catch {
        deleteEntry(cacheKey), stats.fallbacks++
      }
    stats.misses++
    const producedValue = produce()
    try {
      const serializedValue = serialize(producedValue)
      storeEntry(cacheKey, {
        kind: kind,
        data: serializedValue,
        bytes:
          cacheKey.length * 2 +
          (kind === 'geometry' ? packedGeometryBytes(serializedValue) : JSON.stringify(serializedValue).length * 2),
      }),
        (hasDirtyEntries = true),
        schedulePersist()
    } catch {
      stats.fallbacks++
    }
    return producedValue
  }
  function disposeCache() {
    ;(isDisposed = true),
      idleHandle !== null &&
        (typeof env.requestIdleCallback === 'function'
          ? env.cancelIdleCallback?.(idleHandle)
          : env.clearTimeout(idleHandle),
        (idleHandle = null)),
      entryByKey.clear(),
      (totalBytes = 0),
      cachedConnection?.close()
  }
  return (
    env.addEventListener?.('pagehide', disposeCache, {
      once: true,
    }),
    {
      preload: preload,
      dispose: disposeCache,
      value: (primaryKey: any, secondaryKey: any, produce: any, valid: any = () => true) =>
        resolveCachedValue('value', primaryKey, secondaryKey, produce, cloneValue, (restoredValue: any) => {
          if (!valid(restoredValue)) throw Error('Invalid geometry preparation')
          return cloneValue(restoredValue)
        }),
      geometry: (three: any, primaryKey: any, secondaryKey: any, produce: any) =>
        resolveCachedValue(
          'geometry',
          primaryKey,
          [three.REVISION, secondaryKey],
          produce,
          packGeometry,
          (packedGeometry: any) => unpackGeometry(three, packedGeometry),
        ),
      presented() {
        ;(hasPresented = true), log('presented'), schedulePersist()
      },
      stats: () => ({
        ...stats,
        bytes: totalBytes,
        entries: entryByKey.size,
      }),
      whenIdle: () => idleChain,
    }
  )
}

/**
 * 「首帧烘焙结果」类持久缓存的公共状态机（接触阴影、地面反射）。
 *
 * 内存里按 LRU 保留快照；`enqueue` 的生产任务要等首帧 `presented()` 之后才在空闲回调里逐个执行，
 * 产出后写入 IndexedDB；`pagehide` 时自动 dispose。
 * 签名可以是字符串，也可以是延迟求值的函数；`done` 在条目结束（写入、作废、被挤出、dispose）时必定调用一次。
 */
type IdleSnapshotCacheOptions<TSnapshot> = {
  env?: any
  key?: string
  version: string
  databaseName: string
  logPrefix: string
  validate: (snapshot: unknown) => boolean
  snapshotBytes: (snapshot: TSnapshot) => number
  maxPersistedBytes: number
  maxPersistedEntries: number
  /** `stats()` 里内存条目数的字段名（如 floors / receivers）。 */
  sizeStatKey: string
}

type CachedSnapshot<TSnapshot> = { signature: string; data: TSnapshot; bytes: number }
type PendingSnapshot<TSnapshot> = {
  signature: string | (() => string)
  produce: (signature: string) => Promise<TSnapshot | null>
  valid: () => boolean
  done: () => void
}

const MAX_TEXTURE_ENTRY_BYTES = 25165824,
  MAX_TEXTURE_ENTRY_COUNT = 8,
  MAX_PENDING_ENTRIES = 8,
  MAX_SIGNATURE_LENGTH = 1024 * 1024

export function createIdleSnapshotCache<TSnapshot>({
  env = globalThis,
  key = '',
  version,
  databaseName,
  logPrefix,
  validate,
  snapshotBytes,
  maxPersistedBytes,
  maxPersistedEntries,
  sizeStatKey,
}: IdleSnapshotCacheOptions<TSnapshot>) {
  const snapshotByKey = new Map<string, CachedSnapshot<TSnapshot>>(),
    pendingByKey = new Map<string, PendingSnapshot<TSnapshot>>(),
    persistedKeySet = new Set<string>(),
    storageKey = key && JSON.stringify([version, key])
  let cachedConnection: IDBDatabase | null = null,
    openPromise: Promise<IDBDatabase | null> | undefined,
    preloadPromise: Promise<void> | undefined,
    isDisposed = false,
    hasOpenFailed = false,
    hasPresented = false,
    idleHandle: unknown = null,
    isIdleRunning = false,
    idleChain = Promise.resolve(),
    totalBytes = 0
  const stats = {
      hits: 0,
      misses: 0,
      restores: 0,
      writes: 0,
      fallbacks: 0,
    },
    log = createCacheLogger(env, logPrefix, stats)
  function isAvailable() {
    try {
      return !!storageKey && !isDisposed && !hasOpenFailed && !!env.indexedDB
    } catch {
      return false
    }
  }
  function runWithTimeout<TResult>(task: (settle: (result: TResult | null) => void) => void): Promise<TResult | null> {
    return executeTaskWithTimeout(env, task, {
      duration: 1500,
      onTimeout: () => stats.fallbacks++,
    }) as Promise<TResult | null>
  }
  function openDatabase() {
    if (!isAvailable()) return Promise.resolve(null)
    openPromise ||= runWithTimeout<IDBDatabase>((settleOpen) => {
      const openRequest: IDBOpenDBRequest = env.indexedDB.open(databaseName, 1)
      openRequest.onupgradeneeded = () => {
        openRequest.result.createObjectStore('scenes', { keyPath: 'key' })
        openRequest.result.createObjectStore('metadata', { keyPath: 'key' })
      }
      openRequest.onerror = openRequest.onblocked = () => {
        hasOpenFailed = true
        settleOpen(null)
      }
      openRequest.onsuccess = () => {
        if (!isAvailable()) {
          openRequest.result.close()
          settleOpen(null)
          return
        }
        cachedConnection = openRequest.result
        cachedConnection.onversionchange = disposeCache
        settleOpen(cachedConnection)
      }
    })
    return openPromise
  }
  function deleteEntry(cacheKey: string) {
    totalBytes -= snapshotByKey.get(cacheKey)?.bytes || 0
    snapshotByKey.delete(cacheKey)
  }
  function storeSnapshot(cacheKey: unknown, entry: { signature?: unknown; data?: unknown }) {
    if (
      typeof cacheKey != 'string' ||
      typeof entry.signature != 'string' ||
      entry.signature.length > MAX_SIGNATURE_LENGTH ||
      !validate(entry.data)
    )
      return false
    const data = entry.data as TSnapshot
    const entryBytes = snapshotBytes(data) + entry.signature.length * 2
    if (entryBytes > MAX_TEXTURE_ENTRY_BYTES) return false
    deleteEntry(cacheKey)
    while (
      snapshotByKey.size &&
      (snapshotByKey.size >= MAX_TEXTURE_ENTRY_COUNT || totalBytes + entryBytes > MAX_TEXTURE_ENTRY_BYTES)
    )
      deleteEntry(snapshotByKey.keys().next().value!)
    snapshotByKey.set(cacheKey, { signature: entry.signature, data, bytes: entryBytes })
    totalBytes += entryBytes
    return true
  }
  function preload() {
    if (!isAvailable()) return Promise.resolve()
    preloadPromise ||= preloadCacheEntries({
      openDatabase,
      isAvailable,
      storageKey,
      version,
      maxAgeMs: 7 * 86400000,
      runWithTimeout,
      restore: (storedEntries: unknown[]) => {
        restoreCacheEntries(storedEntries, {
          maxEntries: MAX_TEXTURE_ENTRY_COUNT,
          hasEntry: (entryKey: string) => snapshotByKey.has(entryKey) || persistedKeySet.has(entryKey),
          store: storeSnapshot,
          onFallback: () => stats.fallbacks++,
        })
        stats.restores++
        log('restored')
      },
    }).catch(() => {
      stats.fallbacks++
    })
    return preloadPromise
  }
  async function persist() {
    const openedDatabase = await openDatabase()
    if (!openedDatabase || !isAvailable()) return
    const written = await writeCacheRecord(
      openedDatabase,
      {
        storageKey,
        version,
        bytes: totalBytes,
        entries: [...snapshotByKey],
        maxEntries: maxPersistedEntries,
        maxBytes: maxPersistedBytes,
      },
      runWithTimeout,
    )
    if (written) stats.writes++
    else {
      stats.fallbacks++
      hasOpenFailed = true
    }
    log('stored')
  }
  function cancelPendingEntries() {
    for (const pendingEntry of pendingByKey.values()) pendingEntry.done()
    pendingByKey.clear()
  }
  const isStillWanted = (pendingKey: string, pendingEntry: PendingSnapshot<TSnapshot>) =>
    isAvailable() && !persistedKeySet.has(pendingKey) && pendingEntry.valid()
  async function producePending(pendingKey: string, pendingEntry: PendingSnapshot<TSnapshot>) {
    if (!isStillWanted(pendingKey, pendingEntry)) return
    const signature = typeof pendingEntry.signature == 'function' ? pendingEntry.signature() : pendingEntry.signature
    if (!signature || !pendingEntry.valid()) return
    const producedSnapshot = await pendingEntry.produce(signature)
    if (!isAvailable() || !pendingEntry.valid() || !producedSnapshot) return
    if (!storeSnapshot(pendingKey, { signature, data: producedSnapshot })) {
      stats.fallbacks++
      return
    }
    persistedKeySet.add(pendingKey)
    await persist()
  }
  async function flushOne() {
    if (!isAvailable() || !pendingByKey.size) return
    const [pendingKey, pendingEntry] = pendingByKey.entries().next().value!
    pendingByKey.delete(pendingKey)
    try {
      await producePending(pendingKey, pendingEntry)
    } finally {
      pendingEntry.done()
    }
  }
  function scheduleIdleFlush() {
    if (!isAvailable()) {
      cancelPendingEntries()
      return
    }
    if (!hasPresented || isIdleRunning || idleHandle !== null || !pendingByKey.size) return
    const flushPendingEntry = () => {
      idleHandle = null
      isIdleRunning = true
      idleChain = flushOne()
        .catch(() => {
          stats.fallbacks++
        })
        .finally(() => {
          isIdleRunning = false
          scheduleIdleFlush()
        })
    }
    idleHandle = env.requestIdleCallback
      ? env.requestIdleCallback(flushPendingEntry, { timeout: 3000 })
      : env.setTimeout(flushPendingEntry, 250)
  }
  function disposeCache() {
    isDisposed = true
    if (idleHandle !== null) {
      if (typeof env.requestIdleCallback === 'function') env.cancelIdleCallback?.(idleHandle)
      else env.clearTimeout(idleHandle)
      idleHandle = null
    }
    cancelPendingEntries()
    snapshotByKey.clear()
    persistedKeySet.clear()
    totalBytes = 0
    cachedConnection?.close()
  }
  env.addEventListener?.('pagehide', disposeCache, { once: true })
  return {
    preload,
    dispose: disposeCache,
    available: isAvailable,
    has: (cacheKey: string) => isAvailable() && snapshotByKey.has(cacheKey),
    discard(cacheKey: string) {
      deleteEntry(cacheKey)
      persistedKeySet.delete(cacheKey)
      stats.fallbacks++
    },
    peek(cacheKey: string, signature: string | null | undefined): TSnapshot | null {
      if (!isAvailable() || !signature) return null
      const cachedEntry = snapshotByKey.get(cacheKey)
      if (cachedEntry?.signature === signature && validate(cachedEntry.data)) {
        stats.hits++
        persistedKeySet.add(cacheKey)
        log('restored')
        return cachedEntry.data
      }
      stats.misses++
      return null
    },
    enqueue(
      cacheKey: string,
      signature: PendingSnapshot<TSnapshot>['signature'] | null | undefined,
      produce: PendingSnapshot<TSnapshot>['produce'],
      valid: () => boolean,
      done = () => {},
    ) {
      if (
        !isAvailable() ||
        !signature ||
        (typeof signature != 'function' && signature.length > MAX_SIGNATURE_LENGTH) ||
        persistedKeySet.has(cacheKey)
      ) {
        done()
        return
      }
      if (!pendingByKey.has(cacheKey) && pendingByKey.size >= MAX_PENDING_ENTRIES) {
        const oldestPendingKey = pendingByKey.keys().next().value!
        pendingByKey.get(oldestPendingKey)!.done()
        pendingByKey.delete(oldestPendingKey)
      }
      pendingByKey.get(cacheKey)?.done()
      pendingByKey.set(cacheKey, { signature, produce, valid, done })
      scheduleIdleFlush()
    },
    presented() {
      hasPresented = true
      scheduleIdleFlush()
    },
    stats: () => ({
      ...stats,
      bytes: totalBytes,
      [sizeStatKey]: snapshotByKey.size,
    }),
    whenIdle: () => idleChain,
  }
}

const MODEL_CACHE_DB_NAME = 'homeos-templates',
  TEMPLATE_STORE = 'templates',
  METADATA_STORE = 'metadata',
  MAX_TEMPLATE_COUNT = 256,
  MAX_TOTAL_BYTES = 64 * 1024 * 1024,
  MAX_TEMPLATE_BYTES = 8 * 1024 * 1024
export function createModelPersistentCache({
  THREE: THREE,
  env: env = globalThis,
  timeoutMs: timeoutMs = 1000,
}: {
  THREE?: typeof import('three')
  env?: typeof globalThis
  timeoutMs?: number
} = {}) {
  let openPromise,
    cachedConnection: any,
    hasOpenAttempted = false,
    isDisabled = false,
    idleQueue = Promise.resolve()
  const stats = {
      hits: 0,
      misses: 0,
      writes: 0,
      fallbacks: 0,
    },
    log = createCacheLogger(env, '[3D-model-cache]', stats)
  function noteFallback() {
    stats.fallbacks++, log('fallback')
  }
  function isAvailable() {
    try {
      return !isDisabled && !!env.indexedDB && !!THREE!.ObjectLoader
    } catch {
      return false
    }
  }
  function runWithTimeout(
    task: any,
    { duration: durationMs = timeoutMs, disable: disableOnTimeout = true } = {},
  ): Promise<any> {
    return executeTaskWithTimeout(env, task, {
      duration: durationMs,
      onTimeout: () => {
        disableOnTimeout && (isDisabled = true), noteFallback()
      },
    })
  }
  function openDatabase() {
    return isAvailable()
      ? ((openPromise ||= runWithTimeout(
          (resolveOpen: any) => {
            const openRequest = env.indexedDB.open(MODEL_CACHE_DB_NAME, 2)
            ;(openRequest.onupgradeneeded = () => {
              openRequest.result.objectStoreNames.contains(TEMPLATE_STORE) ||
                openRequest.result.createObjectStore(TEMPLATE_STORE, {
                  keyPath: 'key',
                }),
                openRequest.result.objectStoreNames.contains(METADATA_STORE) ||
                  openRequest.result.createObjectStore(METADATA_STORE, {
                    keyPath: 'key',
                  })
            }),
              (openRequest.onerror = openRequest.onblocked =
                () => {
                  ;(isDisabled = true), noteFallback(), resolveOpen(null)
                }),
              (openRequest.onsuccess = () => {
                const connection = openRequest.result
                if (isDisabled) {
                  connection.close(), resolveOpen(null)
                  return
                }
                ;(connection.onversionchange = () => {
                  ;(isDisabled = true), connection.close()
                }),
                  (cachedConnection = connection),
                  resolveOpen(connection)
              })
          },
          {
            duration: Math.max(timeoutMs, 1500),
          },
        )),
        openPromise)
      : Promise.resolve(null)
  }
  async function restore(restoreKey: any, { valid: valid = () => true }: { valid?: () => boolean } = {}) {
    if (!isAvailable() || !valid() || (hasOpenAttempted && !cachedConnection)) return null
    const restoreConnection =
      cachedConnection ||
      (await runWithTimeout(
        (settleConnection: any) => {
          openDatabase().then(settleConnection)
        },
        {
          disable: false,
          duration: Math.min(timeoutMs, 150),
        },
      ))
    if ((restoreConnection || (hasOpenAttempted = true), !restoreConnection || isDisabled || !valid())) return null
    const record = await runWithTimeout((settleRead: any) => {
      const readTransaction = restoreConnection.transaction(TEMPLATE_STORE, 'readonly'),
        request = readTransaction.objectStore(TEMPLATE_STORE).get(restoreKey)
      ;(request.onsuccess = () => settleRead(request.result)),
        (request.onerror = readTransaction.onabort = () => settleRead(null))
    })
    if (isDisabled || !valid()) return null
    if (!record) return (stats.misses++, log('miss'), null)
    try {
      const restored = await restoreModelTemplate(THREE, record.template, {
        env: env,
        timeoutMs: timeoutMs,
        valid: () => !isDisabled && valid(),
      })
      return restored ? (stats.hits++, log('hit'), restored) : null
    } catch {
      noteFallback()
      try {
        const cleanup = restoreConnection.transaction([TEMPLATE_STORE, METADATA_STORE], 'readwrite')
        ;(cleanup.onerror = () => {}),
          cleanup.objectStore(TEMPLATE_STORE).delete(restoreKey),
          cleanup.objectStore(METADATA_STORE).delete(restoreKey)
      } catch {
        /* 清理期失败无需处理：资源可能已释放 / 上下文已丢失，继续走后续清理 */
      }
      return null
    }
  }
  async function saveTemplate(saveKey: any, modelDefinition: any) {
    const saveConnection = await openDatabase()
    if (!saveConnection || isDisabled) return
    let template
    try {
      template = packModelTemplate(THREE, modelDefinition)
    } catch {
      noteFallback()
      return
    }
    if (template.bytes > MAX_TEMPLATE_BYTES) return
    ;(await runWithTimeout((settleWrite: any) => {
      const writeTransaction = saveConnection.transaction([TEMPLATE_STORE, METADATA_STORE], 'readwrite'),
        templateStore = writeTransaction.objectStore(TEMPLATE_STORE),
        metadataStore = writeTransaction.objectStore(METADATA_STORE)
      ;(writeTransaction.oncomplete = () => settleWrite(true)),
        (writeTransaction.onabort = writeTransaction.onerror = () => settleWrite(false)),
        templateStore.put({
          key: saveKey,
          template: template,
          bytes: template.bytes,
          created: Date.now(),
        }),
        metadataStore.put({
          key: saveKey,
          bytes: template.bytes,
          created: Date.now(),
        })
      const getAllRequest = metadataStore.getAll()
      getAllRequest.onsuccess = () => {
        const metadataRecords = getAllRequest.result
        metadataRecords.sort((left: any, right: any) => left.created - right.created)
        let totalBytes = metadataRecords.reduce(
            (accumulatedBytes: any, metadataRecord: any) => accumulatedBytes + (metadataRecord.bytes || 0),
            0,
          ),
          recordCount = metadataRecords.length
        for (const metadataEntry of metadataRecords) {
          if (recordCount <= MAX_TEMPLATE_COUNT && totalBytes <= MAX_TOTAL_BYTES) break
          templateStore.delete(metadataEntry.key),
            metadataStore.delete(metadataEntry.key),
            recordCount--,
            (totalBytes -= metadataEntry.bytes || 0)
        }
      }
    }))
      ? (stats.writes++, log('stored'))
      : ((isDisabled = true), noteFallback())
  }
  function schedule(scheduleKey: any, scheduledModel: any) {
    isAvailable() &&
      (idleQueue = idleQueue.then(
        () =>
          new Promise((resolveIdle) => {
            const saveScheduledTemplate = () => {
              saveTemplate(scheduleKey, scheduledModel).catch(noteFallback).finally(resolveIdle)
            }
            env.requestIdleCallback
              ? env.requestIdleCallback(saveScheduledTemplate, {
                  timeout: 3000,
                })
              : env.setTimeout(saveScheduledTemplate, 250)
          }),
      ))
  }
  function disposeCache() {
    ;(isDisabled = true), cachedConnection?.close(), (cachedConnection = null), (openPromise = null)
  }
  return (
    log(isAvailable() ? 'enabled' : 'unavailable'),
    isAvailable() && openDatabase(),
    env.addEventListener?.(
      'pagehide',
      () => {
        ;(isDisabled = true), cachedConnection?.close()
      },
      {
        once: true,
      },
    ),
    {
      restore: restore,
      schedule: schedule,
      dispose: disposeCache,
      stats: () => ({
        ...stats,
      }),
      whenIdle: () => idleQueue,
    }
  )
}

/**
 * 模板缓存版本号：**必须**随运行时材质逻辑的不兼容变更一起跳。
 *
 * `v4`：修掉 `smallcar` 被调色板整块重建（`car_tms` 丢了图集，只剩纯色壳）之后，
 * 旧 `v3` 模板里存的就是那张「没有 `map` 的材质」。这类脏模板能通过 revision 之外
 * 的所有校验，光改代码不会重建它 —— 必须换版本号让它整批失效、重新从 GLB 打包。
 *
 * `v5`：`v4` 是**在 CSP 还没放行 `connect-src blob:` 时**落盘的，那段时间解析 GLB 内嵌
 * 贴图必然失败（GLTFLoader 对贴图错误是静默 `catch → null`），于是 `v4` 里躺着一批
 * `textureImages` 为空、材质缺 `map` 的记录 —— 其中就包括 `smallcar`。它们能通过 v4 的
 * 全部校验，每次都是「缓存命中」，所以光修 CSP 不会让车恢复贴图。跳到 `v5` 让这批
 * 坏模板整体作废，重新从 GLB 打包。
 *
 * `v7`：2026-10-24 那批重建（`kitchensink` / `kitchencooktop` 从 1 个网格拆成 8 个槽位、
 * 15 款庭院植物重出）改了 GLB 字节与产物结构，而模板存的是**几何 + UV + 材质**，
 * 光换 URL 键只能让新请求拿到新字节，本地 IndexedDB 里旧模板仍按旧描述符命中 ——
 * 画面依旧是「三块实心箱子」的水盆柜 / 燃气灶柜。跳版本号让全库模板重新打包。
 *
 * `v8`：小汽车换回 **原始资产**（`car_tms` 图集自带车窗 / 车灯 / 内饰，
 * 车身只有这一个材质），并撤掉期间加过的运行期切分（`smallcar-wheel` / 玻璃舱）。
 * 模板缓存 key 不含 GLB 字节，不跳版本号的话旧模板仍按旧几何命中 ——
 * 画面不会变（这正是之前「代码改了、车还是白的」的原因）。
 */
const MODEL_TEMPLATE_REVISION = '20261128-smallcar-upstream-v8'

/** 模板里一个打包属性的最小结构。 */
type PackedAttribute = {
  array: unknown
  itemSize: number
  normalized?: boolean
  name?: string
  usage?: number
}

/** 模板里一个打包几何体的结构（落盘格式）。 */
type PackedGeometry = {
  attributes: Record<string, PackedAttribute>
  index: PackedAttribute | null
  groups: { start: number; count: number; materialIndex: number }[]
  drawRange: { start: number; count: number }
  name?: string
  userData?: Record<string, unknown>
  box?: unknown[] | null
  sphere?: unknown[] | null
}

/** 打包材质颜色时只挑 isColor 属性，并调用它的 toArray()。 */
type ColorLike = { isColor?: boolean; toArray: () => number[] }

export function modelTemplateKey(THREE: any, modelType: any, modelDefinition: any) {
  return JSON.stringify([MODEL_TEMPLATE_REVISION, THREE.REVISION, modelType, modelDefinition])
}
function packAttribute(attribute: any) {
  if (attribute.isInstancedBufferAttribute || attribute.isFloat16BufferAttribute) throw Error('Unsupported attribute')
  let packedArray = attribute.array
  if (attribute.isInterleavedBufferAttribute) {
    packedArray = new attribute.data.array.constructor(attribute.count * attribute.itemSize)
    for (let index = 0; index < attribute.count; index++)
      for (let component = 0; component < attribute.itemSize; component++)
        packedArray[index * attribute.itemSize + component] =
          attribute.data.array[index * attribute.data.stride + attribute.offset + component]
  }
  return {
    array: packedArray,
    itemSize: attribute.itemSize,
    normalized: attribute.normalized,
    name: attribute.name,
    usage: attribute.usage ?? attribute.data?.usage,
  }
}
/** 只取几何体的包围盒/包围球，供模板落盘（可提前算好，避免 unpack 时再遍历）。 */
function describeGeometryBounds(geometry: any) {
  return {
    box: geometry.boundingBox ? [geometry.boundingBox.min.toArray(), geometry.boundingBox.max.toArray()] : null,
    sphere: geometry.boundingSphere ? [geometry.boundingSphere.center.toArray(), geometry.boundingSphere.radius] : null,
  }
}
/** 遍历模型，按几何体 uuid 收集包围盒/包围球。 */
export function captureModelTemplateBounds(source: any) {
  const boundsByUuid: Record<string, any> = {}
  return (
    source.traverse((node: any) => {
      node.geometry &&
        !(boundsByUuid as any)[node.geometry.uuid] &&
        ((boundsByUuid as any)[node.geometry.uuid] = describeGeometryBounds(node.geometry))
    }),
    boundsByUuid
  )
}
function packModelTemplate(threeApi: any, { source: source, size: size, bounds: bounds }: any) {
  const packedGeometries: Record<string, any> = {},
    packedMaterialColors: Record<string, any> = {},
    serializationMeta = {
      geometries: {} as Record<string, any>,
      materials: {} as Record<string, any>,
      textures: {} as Record<string, any>,
      images: {} as Record<string, any>,
      shapes: {} as Record<string, any>,
      skeletons: {} as Record<string, any>,
      animations: {} as Record<string, any>,
      nodes: {} as Record<string, any>,
    }
  let totalAttributeBytes = 0
  const textureSet = new Set(),
    packedTransforms: Record<string, any> = {},
    materialIdByUuid = new Map()
  source.traverse((node: any) => {
    if (
      !['Group', 'Object3D', 'Mesh'].includes(node.type) ||
      node.animations?.length ||
      node.isSkinnedMesh ||
      node.isInstancedMesh ||
      node.isBatchedMesh
    )
      throw Error('Not a static template')
    if (
      (((packedTransforms as any)[node.uuid] = {
        position: node.position.toArray(),
        quaternion: node.quaternion.toArray(),
        scale: node.scale.toArray(),
        order: node.rotation.order,
      }),
      node.material)
    )
      for (const material of ([] as any[]).concat(node.material)) {
        if (!['MeshStandardMaterial', 'MeshPhysicalMaterial', 'MeshBasicMaterial'].includes(material.type))
          throw Error('Material needs the original loader')
        materialIdByUuid.set(material.uuid, material.id)
        for (const materialValue of Object.values(material as Record<string, any>))
          materialValue?.isTexture && textureSet.add(materialValue)
        ;(packedMaterialColors as any)[material.uuid] = Object.fromEntries(
          Object.entries(material as Record<string, ColorLike>)
            .filter(([, propertyValue]) => propertyValue?.isColor)
            .map(([key, colorValue]) => [key, colorValue.toArray()]),
        )
      }
    const geometry = node.geometry
    if (!geometry || (packedGeometries as any)[geometry.uuid]) return
    if (Object.keys(geometry.morphAttributes || {}).length) throw Error('Morphs need the original loader')
    const packedAttributes = Object.fromEntries(
        Object.entries(geometry.attributes).map(([name, geometryAttribute]) => [
          name,
          packAttribute(geometryAttribute),
        ]),
      ),
      packedIndex = geometry.index ? packAttribute(geometry.index) : null
    for (const packedAttribute of [...Object.values(packedAttributes), packedIndex].filter(Boolean))
      totalAttributeBytes += packedAttribute!.array.byteLength
    ;((packedGeometries as any)[geometry.uuid] = {
      attributes: packedAttributes,
      index: packedIndex,
      groups: geometry.groups,
      drawRange: geometry.drawRange,
      name: geometry.name,
      userData: geometry.userData,
      ...(bounds?.[geometry.uuid] || describeGeometryBounds(geometry)),
    }),
      ((serializationMeta.geometries as any)[geometry.uuid] = {})
  })
  const packedTextures = packModelTextures(textureSet, serializationMeta)
  totalAttributeBytes += packedTextures.bytes
  const serializedObject = source.toJSON(serializationMeta).object
  if (Object.keys(serializationMeta.animations).length) throw Error('Non-static template')
  return {
    revision: MODEL_TEMPLATE_REVISION,
    three: threeApi.REVISION,
    size: size.toArray(),
    object: serializedObject,
    materials: Object.values(serializationMeta.materials as Record<string, any>).sort(
      (materialA, materialB) => materialIdByUuid.get(materialA.uuid) - materialIdByUuid.get(materialB.uuid),
    ),
    materialColors: packedMaterialColors,
    geometries: packedGeometries,
    transforms: packedTransforms,
    bytes: totalAttributeBytes,
    textures: Object.values(serializationMeta.textures),
    textureImages: packedTextures.images,
    textureMatrices: packedTextures.matrices,
  }
}
function unpackModelTemplate(threeModule: any, template: any, decodedTextures: Record<string, any> = {}) {
  if (
    template?.revision !== MODEL_TEMPLATE_REVISION ||
    template.three !== threeModule.REVISION ||
    template.size?.length !== 3 ||
    !template.size.every((sizeValue: any) => Number.isFinite(sizeValue) && sizeValue > 0.001)
  )
    throw Error('Invalid template')
  const geometryByUuid: Record<string, { dispose: () => void }> = {},
    materialByUuid: Record<string, { dispose: () => void }> = {},
    unpackAttribute = (packed: any) => {
      const sourceArray = packed?.array,
        sourceArrayLength = sourceArray?.length
      if (
        !ArrayBuffer.isView(sourceArray) ||
        sourceArray instanceof DataView ||
        !sourceArrayLength ||
        !Number.isInteger(packed.itemSize) ||
        packed.itemSize < 1 ||
        packed.itemSize > 4 ||
        sourceArrayLength % packed.itemSize
      )
        throw Error('Invalid attribute')
      const unpackedAttribute = new threeModule.BufferAttribute(sourceArray, packed.itemSize, packed.normalized)
      return (
        (unpackedAttribute.name = packed.name || ''),
        packed.usage !== undefined && unpackedAttribute.setUsage(packed.usage),
        unpackedAttribute
      )
    }
  try {
    for (const [uuid, packedGeometry] of Object.entries(template.geometries as Record<string, PackedGeometry>)) {
      const restoredGeometry = (geometryByUuid[uuid] = new threeModule.BufferGeometry())
      ;(restoredGeometry.uuid = uuid),
        (restoredGeometry.name = packedGeometry.name),
        (restoredGeometry.userData = packedGeometry.userData)
      for (const [attributeName, packedGeometryAttribute] of Object.entries(packedGeometry.attributes))
        restoredGeometry.setAttribute(attributeName, unpackAttribute(packedGeometryAttribute))
      if (!restoredGeometry.attributes.position) throw Error('Missing positions')
      packedGeometry.index && restoredGeometry.setIndex(unpackAttribute(packedGeometry.index))
      for (const group of packedGeometry.groups)
        restoredGeometry.addGroup(group.start, group.count, group.materialIndex)
      restoredGeometry.setDrawRange(packedGeometry.drawRange.start, packedGeometry.drawRange.count),
        packedGeometry.box &&
          (restoredGeometry.boundingBox = new threeModule.Box3(
            new threeModule.Vector3().fromArray(packedGeometry.box[0]),
            new threeModule.Vector3().fromArray(packedGeometry.box[1]),
          )),
        packedGeometry.sphere &&
          (restoredGeometry.boundingSphere = new threeModule.Sphere(
            new threeModule.Vector3().fromArray(packedGeometry.sphere[0]),
            packedGeometry.sphere[1],
          ))
    }
    const objectLoader = new threeModule.ObjectLoader()
    if ((template.textures || []).some((texture: any) => !(decodedTextures as any)[texture.uuid]))
      throw Error('Textures must be decoded first')
    Object.assign(materialByUuid, objectLoader.parseMaterials(template.materials, decodedTextures))
    for (const [materialUuid, colors] of Object.entries(template.materialColors || {}))
      for (const [colorKey, color] of Object.entries(colors as Record<string, any>))
        (materialByUuid as any)[materialUuid][colorKey].fromArray(color)
    const validateNode = (validatedNode: any) => {
      if (
        !validatedNode ||
        !['Group', 'Object3D', 'Mesh'].includes(validatedNode.type) ||
        validatedNode.matrix?.length !== 16 ||
        !validatedNode.matrix.every(Number.isFinite)
      )
        throw Error('Invalid node')
      if (
        validatedNode.type === 'Mesh' &&
        (!geometryByUuid[validatedNode.geometry] ||
          ![].concat(validatedNode.material).every((meshMaterialUuid) => materialByUuid[meshMaterialUuid]))
      )
        throw Error('Missing mesh data')
      for (const child of validatedNode.children || []) validateNode(child)
    }
    validateNode(template.object)
    const loadedSource = objectLoader.parseObject(template.object, geometryByUuid, materialByUuid, {}, {})
    return (
      loadedSource.traverse((restoredNode: any) => {
        const packedTransform = template.transforms?.[restoredNode.uuid]
        if (
          !packedTransform ||
          packedTransform.position?.length !== 3 ||
          packedTransform.quaternion?.length !== 4 ||
          packedTransform.scale?.length !== 3 ||
          ![...packedTransform.position, ...packedTransform.quaternion, ...packedTransform.scale].every(Number.isFinite)
        )
          throw Error('Invalid transform')
        ;(restoredNode.rotation.order = packedTransform.order),
          restoredNode.position.fromArray(packedTransform.position),
          restoredNode.quaternion.fromArray(packedTransform.quaternion),
          restoredNode.scale.fromArray(packedTransform.scale)
      }),
      loadedSource.updateMatrixWorld(true),
      {
        source: loadedSource,
        size: new threeModule.Vector3().fromArray(template.size),
        bounds: captureModelTemplateBounds(loadedSource),
      }
    )
  } catch (unpackError: any) {
    throw (
      Object.values(geometryByUuid).forEach((cachedGeometry) => cachedGeometry.dispose()),
      Object.values(materialByUuid).forEach((cachedMaterial) => cachedMaterial.dispose()),
      unpackError
    )
  }
}
async function restoreModelTemplate(threeModule: any, template: any, options: any = {}) {
  if (template?.revision !== MODEL_TEMPLATE_REVISION || template.three !== threeModule.REVISION)
    throw Error('Invalid template')
  if (!template.textures?.length) return unpackModelTemplate(threeModule, template)
  const decodedTextures = await restoreModelTextures(threeModule, template, options)
  if (!decodedTextures) return null
  try {
    return options.valid && !options.valid()
      ? (Object.values(decodedTextures).forEach((decodedTexture) => decodedTexture.dispose()), null)
      : unpackModelTemplate(threeModule, template, decodedTextures)
  } catch (unpackError: any) {
    throw (Object.values(decodedTextures).forEach((decodedTexture) => decodedTexture.dispose()), unpackError)
  }
}

/**
 * 模型贴图的磁盘缓存：把 GLB 内嵌的图片（PNG/JPEG）从 bufferView 里抠出来，
 * 连同「这张纹理当时挂在哪个 ImageBitmap」一起记下来，
 * 之后模型模板落盘时可以只存图片原始字节，热启动时再解码还原。
 */
const MAX_TEXTURE_DATA_BYTES = 8 * 1024 * 1024,
  MAX_TEXTURE_PIXELS = 4 * 1024 * 1024,
  originalTextureRecord = new WeakMap()

/**
 * 图片字节的 FNV-1a 双哈希指纹（mime/尺寸/长度 + 两个 32 位散列）。
 *
 * 逐字节 `for…of` 会走迭代器协议（每个元素一次 next()），当前实现最容易在主线程上
 * 吃掉 10–25ms（1–3MB 内嵌图）。改成带步长的索引采样：mime + 宽高 + 字节长度已经
 * 唯一确定了「这张图是不是同一张」，采样只用于兜住「同尺寸不同内容」的极小概率，
 * 因此按 16 字节等距取样即可，指纹长度不变、判定语义不变。
 */
const TEXTURE_HASH_SAMPLE_STRIDE = 16

function textureImageKey(textureImage: any) {
  let hashA = 2166136261,
    hashB = 3339675911
  const imageBytes = textureImage.data,
    byteLength = imageBytes.length
  for (let byteIndex = 0; byteIndex < byteLength; byteIndex += TEXTURE_HASH_SAMPLE_STRIDE) {
    const byte = imageBytes[byteIndex]
    ;(hashA = Math.imul(hashA ^ byte, 16777619)), (hashB = Math.imul(hashB ^ byte, 2246822519))
  }
  return JSON.stringify([
    textureImage.mimeType,
    textureImage.width,
    textureImage.height,
    imageBytes.length,
    hashA >>> 0,
    hashB >>> 0,
  ])
}
/**
 * 取「已解码图片」的像素尺寸。
 *
 * 为什么不能只认 `<img>`：Chromium / Safari 17+ 下 GLTFLoader 会走 `ImageBitmapLoader`，
 * `texture.image` 是一个 `ImageBitmap`（没有 `tagName` / `complete` / `naturalWidth`）。
 * 旧判定只放行 `IMG`，于是**所有带贴图的模型都记不上账**，`packModelTextures` 随即
 * 抛 `Texture needs the original loader`，整个模板缓存写入被放弃 —— 车、电视这类靠贴图
 * 出图的模型就永远进不了缓存。
 */
function decodedImageSize(image: any) {
  if (!image) return null
  if (image.tagName === 'IMG')
    return image.complete && image.naturalWidth && image.naturalHeight
      ? { width: image.naturalWidth, height: image.naturalHeight }
      : null
  const width = image.width,
    height = image.height
  return Number.isInteger(width) && Number.isInteger(height) && width > 0 && height > 0 ? { width, height } : null
}
/** 只接受体积/像素在预算内的 PNG/JPEG 内嵌图。 */
function isValidTextureImage(textureImage: any) {
  return (
    textureImage &&
    ['image/png', 'image/jpeg'].includes(textureImage.mimeType) &&
    textureImage.data instanceof Uint8Array &&
    textureImage.data.length > 0 &&
    textureImage.data.length <= MAX_TEXTURE_DATA_BYTES &&
    Number.isInteger(textureImage.width) &&
    Number.isInteger(textureImage.height) &&
    textureImage.width > 0 &&
    textureImage.height > 0 &&
    textureImage.width * textureImage.height <= MAX_TEXTURE_PIXELS
  )
}
/** 记下「纹理 <-> 抠出的图片字节」的对应关系，供后续 pack 使用。 */
function rememberTexture(texture: any, textureImage: any) {
  const pixels = texture.image
  originalTextureRecord.set(texture, {
    image: textureImage,
    version: texture.version,
    source: texture.source,
    sourceVersion: texture.source.version,
    pixels: pixels,
    src: pixels?.src,
    width: textureImage.width,
    height: textureImage.height,
    /** `ImageBitmap` 没有 `complete` / `src`，校验只能比尺寸。 */
    isBitmap: typeof ImageBitmap != 'undefined' && pixels instanceof ImageBitmap,
  })
}
/** 只有纹理仍指向当初记下的那些对象、且没被换成 DataTexture/压缩纹理时，记录才有效。 */
function originalTextureRecordFor(texture: any) {
  const record = originalTextureRecord.get(texture)
  if (
    !record ||
    texture.version !== record.version ||
    texture.source !== record.source ||
    texture.source.version !== record.sourceVersion ||
    texture.image !== record.pixels ||
    texture.isRenderTargetTexture ||
    texture.isVideoTexture ||
    texture.isDataTexture ||
    texture.isCompressedTexture ||
    texture.mipmaps.length
  )
    return null
  if (record.isBitmap)
    return record.pixels?.width === record.width && record.pixels?.height === record.height ? record : null
  return record.pixels?.src === record.src &&
    record.pixels?.complete &&
    record.pixels?.naturalWidth === record.width &&
    record.pixels?.naturalHeight === record.height
    ? record
    : null
}
/** 遍历 GLTF，把可从 bufferView 直接取出的内嵌图片记下来（跳过扩展纹理 / 非内嵌图）。 */
export async function prepareModelTextures(gltf: any) {
  const parser = gltf?.parser,
    scene = gltf?.scene
  if (!parser?.json || !parser.associations || !scene) return
  const textureSet = new Set<any>(),
    imagePromiseBySourceId = new Map()
  scene.traverse((node: any) => {
    for (const material of [].concat(node.material || []))
      for (const materialValue of Object.values(material as Record<string, any>))
        materialValue?.isTexture && textureSet.add(materialValue)
  }),
    await Promise.all(
      [...textureSet].map(async (texture) => {
        try {
          const textureIndex = parser.associations.get(texture)?.textures,
            textureDefinition = parser.json.textures?.[textureIndex],
            imageDefinition = parser.json.images?.[textureDefinition?.source],
            decodedSize = decodedImageSize(texture.image)
          if (
            !imageDefinition ||
            !Number.isInteger(imageDefinition.bufferView) ||
            textureDefinition.extensions ||
            !decodedSize
          )
            return
          imagePromiseBySourceId.has(textureDefinition.source) ||
            imagePromiseBySourceId.set(
              textureDefinition.source,
              (async () => {
                const bufferViewData = await parser.getDependency('bufferView', imageDefinition.bufferView),
                  textureImage: any = {
                    mimeType: imageDefinition.mimeType,
                    width: decodedSize.width,
                    height: decodedSize.height,
                    data: new Uint8Array(bufferViewData).slice(),
                  }
                return isValidTextureImage(textureImage)
                  ? ((textureImage.key = textureImageKey(textureImage)), textureImage)
                  : null
              })(),
            )
          const textureImage = await imagePromiseBySourceId.get(textureDefinition.source)
          textureImage && rememberTexture(texture, textureImage)
        } catch {
          /* 贴图缓存写入 best-effort：条目已失效或解码器已释放时跳过，不影响本次渲染 */
        }
      }),
    )
}
/** 稳定贴图键：拿「图片指纹 + 采样/坐标参数」当键，引擎判定参数全都没变就能复用。 */
export function stableModelTextureKey(texture: any) {
  const record = originalTextureRecordFor(texture)
  return record
    ? [
        record.image.key,
        texture.mapping,
        texture.channel,
        texture.wrapS,
        texture.wrapT,
        texture.magFilter,
        texture.minFilter,
        texture.anisotropy,
        texture.format,
        texture.internalFormat,
        texture.type,
        texture.colorSpace,
        texture.flipY,
        texture.premultiplyAlpha,
        texture.unpackAlignment,
        texture.generateMipmaps,
        texture.offset.toArray(),
        texture.repeat.toArray(),
        texture.center.toArray(),
        texture.rotation,
        texture.matrixAutoUpdate,
        texture.matrixAutoUpdate ? null : texture.matrix.toArray(),
      ]
    : null
}
/** 把一组纹理打成物理贴图：图片按 source.uuid 去重存字节，另存每张纹理的 UV 变换矩阵。 */
function packModelTextures(textureSet: any, serializationMeta: any) {
  const textureImagesBySourceUuid: Record<string, any> = {},
    textureMatricesByTextureUuid: Record<string, any> = {}
  let totalTextureBytes = 0,
    totalTexturePixels = 0
  if (textureSet.size > 32) throw Error('Too many textures')
  for (const texture of textureSet) {
    const record = originalTextureRecordFor(texture)
    if (!record) throw Error('Texture needs the original loader')
    const sourceUuid = texture.source.uuid
    textureImagesBySourceUuid[sourceUuid] ||
      ((textureImagesBySourceUuid[sourceUuid] = record.image),
      (totalTextureBytes += record.image.data.byteLength),
      (totalTexturePixels += record.image.width * record.image.height)),
      (serializationMeta.images[sourceUuid] = {
        uuid: sourceUuid,
      }),
      (textureMatricesByTextureUuid[texture.uuid] = {
        autoUpdate: texture.matrixAutoUpdate,
        elements: texture.matrix.toArray(),
      })
  }
  if (
    Object.keys(textureImagesBySourceUuid).length > 16 ||
    totalTextureBytes > MAX_TEXTURE_DATA_BYTES ||
    totalTexturePixels > MAX_TEXTURE_PIXELS
  )
    throw Error('Texture budget exceeded')
  for (const texture of textureSet) texture.toJSON(serializationMeta)
  return {
    images: textureImagesBySourceUuid,
    matrices: textureMatricesByTextureUuid,
    bytes: totalTextureBytes,
  }
}
/** 从字节解出一张可用的图片元素（带超时与取消校验）。 */
function decodeTextureImage(textureImage: any, env: any, valid: any, timeoutMs: any) {
  return new Promise((resolve, reject) => {
    let imageElement: any,
      objectUrl: any,
      timeoutHandle: any,
      isSettled = false
    const settle = (decodeError: any) => {
      isSettled ||
        ((isSettled = true),
        env.clearTimeout(timeoutHandle),
        imageElement && (imageElement.onload = imageElement.onerror = null),
        objectUrl && env.URL.revokeObjectURL(objectUrl),
        decodeError ? (imageElement && (imageElement.src = ''), reject(decodeError)) : resolve(imageElement))
    }
    try {
      ;(imageElement = new env.Image()),
        (objectUrl = env.URL.createObjectURL(
          new env.Blob([textureImage.data], {
            type: textureImage.mimeType,
          }),
        )),
        (timeoutHandle = env.setTimeout(() => settle(Error('Cached image decode timeout')), timeoutMs)),
        (imageElement.onload = () =>
          settle(
            !valid() ||
              imageElement.naturalWidth !== textureImage.width ||
              imageElement.naturalHeight !== textureImage.height
              ? Error('Cached image changed or cancelled')
              : null,
          )),
        (imageElement.onerror = () => settle(Error('Invalid cached image'))),
        (imageElement.src = objectUrl)
    } catch (decodeError: any) {
      settle(decodeError)
    }
  })
}
/** 贴图解码的并发度：单张解码只占一个 Image 解码任务，4 路足够吃满解码器，又不与首屏其它解码抢带宽。 */
const TEXTURE_DECODE_CONCURRENCY = 4
/**
 * 并发解码模板里的全部贴图字节，所有图片共用同一个截止时间。
 *
 * 串行实现里每张图都拿满 timeoutMs，16 张图的最坏耗时就是 16 × timeoutMs（默认 1000ms 即整整 16 秒），
 * 而这段代码挡在模型缓存恢复的首屏路径上，慢一帧都要等。改成按剩余时间派发后整体最坏耗时回到一个
 * timeoutMs；单张解码仍然沿用 decodeTextureImage 里的超时与 valid() 取消校验。
 */
async function decodeTextureImages(entries: [string, any][], env: any, valid: () => boolean, timeoutMs: any) {
  const deadline = Date.now() + (Number(timeoutMs) || 0),
    decodedByImageUuid: Record<string, any> = {},
    queue = entries.slice()
  const decodeLane = async () => {
    for (let entry = queue.shift(); entry; entry = queue.shift()) {
      if (!valid()) return
      const remainingMs = deadline - Date.now()
      if (remainingMs <= 0) throw Error('Cached image decode timeout')
      decodedByImageUuid[entry[0]] = await decodeTextureImage(entry[1], env, valid, remainingMs)
    }
  }
  await Promise.all(Array.from({ length: Math.min(TEXTURE_DECODE_CONCURRENCY, queue.length) }, decodeLane))
  return entries.map(([imageUuid]) => [imageUuid, decodedByImageUuid[imageUuid]] as [string, any])
}
/** 解码模板里的贴图字节并还原贴图集合；预算/时效/取消校验任一不满足就整体失败。 */
async function restoreModelTextures(
  three: any,
  template: any,
  { env: env = globalThis, valid: valid = () => true, timeoutMs: timeoutMs = 1000 } = {},
) {
  const sourceByImageUuid: Record<string, any> = {},
    textureImages = template.textureImages || {},
    restoredTextures: Record<string, any> = {},
    textureDefinitions = template.textures || []
  if (!textureDefinitions.length && !Object.keys(textureImages).length) return restoredTextures
  if (textureDefinitions.length > 32 || Object.keys(textureImages).length > 16) throw Error('Too many cached textures')
  let totalPixels = 0,
    totalBytes = 0
  for (const textureImage of Object.values(textureImages as Record<string, any>)) {
    if (!isValidTextureImage(textureImage) || textureImage.key !== textureImageKey(textureImage))
      throw Error('Invalid cached image')
    ;(totalPixels += textureImage.width * textureImage.height), (totalBytes += textureImage.data.byteLength)
  }
  if (totalPixels > MAX_TEXTURE_PIXELS || totalBytes > MAX_TEXTURE_DATA_BYTES)
    throw Error('Cached images exceed budget')
  for (const textureDefinition of textureDefinitions)
    if (!textureImages[textureDefinition.image] || !template.textureMatrices?.[textureDefinition.uuid])
      throw Error('Missing cached texture')
  try {
    const decodedImageEntries = await decodeTextureImages(Object.entries(textureImages), env, valid, timeoutMs)
    if (!valid()) return null
    for (const [imageUuid, imageElement] of decodedImageEntries)
      sourceByImageUuid[imageUuid] = new three.TextureSource(imageElement)
    Object.assign(restoredTextures, new three.ObjectLoader().parseTextures(textureDefinitions, sourceByImageUuid))
    for (const textureDefinition of textureDefinitions) {
      const restoredTexture = restoredTextures[textureDefinition.uuid],
        textureMatrix = template.textureMatrices[textureDefinition.uuid]
      if (textureMatrix.elements?.length !== 9 || !textureMatrix.elements.every(Number.isFinite))
        throw Error('Invalid texture matrix')
      ;(restoredTexture.matrixAutoUpdate = textureMatrix.autoUpdate),
        restoredTexture.matrix.fromArray(textureMatrix.elements),
        (restoredTexture.needsUpdate = true),
        rememberTexture(restoredTexture, textureImages[textureDefinition.image])
    }
    return restoredTextures
  } catch (restoreError: any) {
    if ((Object.values(restoredTextures).forEach((restoredTexture) => restoredTexture.dispose()), !valid())) return null
    throw restoreError
  }
}

const SCENE_PREPARATION_VERSION = '20260923-v1'
const SCENE_STORE = 'scenes'
export function scenePreparationKey(lightHistoryScope: any, projectId: any, sceneId: any, source = '') {
  return lightHistoryScope && projectId && sceneId
    ? JSON.stringify([SCENE_PREPARATION_VERSION, lightHistoryScope, projectId, sceneId, source])
    : ''
}
function isUsablePreparedDocument(preparedDocument: any) {
  return (
    preparedDocument?.schemaVersion === 8 &&
    Array.isArray(preparedDocument.floors) &&
    preparedDocument.floors.length > 0 &&
    preparedDocument.floors.some((floor: any) => floor.id === preparedDocument.activeFloorId) &&
    preparedDocument.baseLighting &&
    preparedDocument.combinedCameraSettings &&
    preparedDocument.floors.every(
      (floorEntry: any) =>
        floorEntry.id &&
        floorEntry.scene?.settings &&
        ['walls', 'items', 'doors', 'windows', 'railings'].every((part) => Array.isArray(floorEntry.scene[part])),
    )
  )
}
function reusableScenePreparation(preparedEntry: any, options: any) {
  return (
    !!preparedEntry &&
    preparedEntry.version === SCENE_PREPARATION_VERSION &&
    typeof options?.syncKey == 'string' &&
    !!options.syncKey &&
    preparedEntry.syncKey === options.syncKey &&
    isUsablePreparedDocument(preparedEntry.document)
  )
}
export function createScenePersistentCache({ env: env = globalThis, timeoutMs: timeoutMs = 120 } = {}) {
  let openPromise,
    currentDatabase: any,
    isDisabled = false,
    idleChain = Promise.resolve()
  const entryByKey = new Map(),
    preloadByKey = new Map(),
    stats = {
      hits: 0,
      writes: 0,
      fallbacks: 0,
    },
    log = createCacheLogger(env, '[3D-scene-cache]', stats)
  function runWithTimeout(task: any, operationTimeoutMs = timeoutMs) {
    return executeTaskWithTimeout(env, task, {
      duration: operationTimeoutMs,
      onTimeout: () => stats.fallbacks++,
    })
  }
  function open() {
    return isDisabled
      ? Promise.resolve(null)
      : ((openPromise ||= runWithTimeout((settleOpen: any) => {
          if (!env.indexedDB) {
            settleOpen(null)
            return
          }
          const openRequest = env.indexedDB.open('homeos-scenes', 1)
          let hasOpenFailed = false
          ;(openRequest.onupgradeneeded = () =>
            openRequest.result.createObjectStore(SCENE_STORE, {
              keyPath: 'key',
            })),
            (openRequest.onerror = openRequest.onblocked =
              () => {
                ;(hasOpenFailed = true), settleOpen(null)
              }),
            (openRequest.onsuccess = () => {
              const database = openRequest.result
              if (isDisabled || hasOpenFailed) {
                database.close(), settleOpen(null)
                return
              }
              ;(currentDatabase = database),
                (database.onversionchange = () => {
                  ;(isDisabled = true), database.close()
                }),
                settleOpen(database)
            })
        }, 1500)),
        openPromise)
  }
  function preload(preloadKey: any) {
    return !preloadKey || isDisabled
      ? Promise.resolve(null)
      : (entryByKey.has(preloadKey) ||
          entryByKey.set(
            preloadKey,
            runWithTimeout((settleRead: any) => {
              open()
                .then((opened: any) => {
                  if (!opened || isDisabled) {
                    settleRead(null)
                    return
                  }
                  try {
                    const readTransaction = opened.transaction(SCENE_STORE, 'readonly'),
                      readRequest = readTransaction.objectStore(SCENE_STORE).get(preloadKey)
                    ;(readRequest.onerror = readTransaction.onabort = () => settleRead(null)),
                      (readRequest.onsuccess = () => {
                        const loadedEntry = readRequest.result
                        !isDisabled &&
                        loadedEntry?.version === SCENE_PREPARATION_VERSION &&
                        Date.now() - loadedEntry.created < 7 * 86400000
                          ? (preloadByKey.set(preloadKey, loadedEntry),
                            stats.hits++,
                            log('restored'),
                            settleRead(loadedEntry))
                          : settleRead(null)
                      })
                  } catch {
                    settleRead(null)
                  }
                })
                .catch(() => settleRead(null))
            }),
          ),
        entryByKey.get(preloadKey))
  }
  function schedule(scheduleKey: any, record: any, document: any) {
    if (!scheduleKey || isDisabled || !record?.syncKey || !isUsablePreparedDocument(document)) return
    let entry: Record<string, any>
    try {
      entry = {
        key: scheduleKey,
        version: SCENE_PREPARATION_VERSION,
        syncKey: record.syncKey,
        document: env.structuredClone(document),
        created: Date.now(),
      }
    } catch {
      return
    }
    idleChain = idleChain.then(
      () =>
        new Promise((resolveIdle) => {
          const flushEntry = async () => {
            try {
              const openedDatabase = currentDatabase || (await open())
              if (
                !openedDatabase ||
                isDisabled ||
                ((entry.bytes = JSON.stringify(entry).length * 2), entry.bytes > 8388608)
              )
                return
              ;(await runWithTimeout((settleWrite: any) => {
                const writeTransaction = openedDatabase.transaction(SCENE_STORE, 'readwrite'),
                  objectStore = writeTransaction.objectStore(SCENE_STORE)
                ;(writeTransaction.oncomplete = () => settleWrite(true)),
                  (writeTransaction.onerror = writeTransaction.onabort = () => settleWrite(false)),
                  objectStore.put(entry)
                const getAllRequest = objectStore.getAll()
                getAllRequest.onsuccess = () => {
                  const existingEntries = getAllRequest.result.sort(
                    (entryA: any, entryB: any) => entryA.created - entryB.created,
                  )
                  let totalBytes = existingEntries.reduce(
                      (byteSum: any, storedEntry: any) => byteSum + (storedEntry.bytes || 0),
                      0,
                    ),
                    remainingCount = existingEntries.length
                  for (const candidateEntry of existingEntries) {
                    if (remainingCount <= 8 && totalBytes <= 33554432) break
                    objectStore.delete(candidateEntry.key), remainingCount--, (totalBytes -= candidateEntry.bytes || 0)
                  }
                }
              }, 1500)) && (stats.writes++, log('stored'))
            } catch {
              stats.fallbacks++
            } finally {
              resolveIdle()
            }
          }
          env.requestIdleCallback
            ? env.requestIdleCallback(flushEntry, {
                timeout: 3000,
              })
            : env.setTimeout(flushEntry, 250)
        }),
    )
  }
  function disposeCache() {
    ;(isDisabled = true),
      entryByKey.clear(),
      preloadByKey.clear(),
      currentDatabase?.close(),
      (currentDatabase = null),
      (openPromise = null)
  }
  return (
    env.addEventListener?.('pagehide', disposeCache, {
      once: true,
    }),
    {
      preload: preload,
      peek: (peekKey: any) => preloadByKey.get(peekKey) || null,
      schedule: schedule,
      dispose: disposeCache,
      whenIdle: () => idleChain,
      stats: () => ({
        ...stats,
      }),
    }
  )
}
export function prepareSceneDocument(sceneRecord: any, cachedEntry: any, generate: any) {
  const reused = reusableScenePreparation(cachedEntry, sceneRecord)
  return {
    document: reused ? cachedEntry.document : generate(sceneRecord.scene),
    reused: reused,
  }
}
