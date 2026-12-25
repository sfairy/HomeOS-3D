/* knip: used by PWA runtime; homeos/frontend/src/core/base/pwa-update.ts navigator.serviceWorker.register('/sw.js'), backend spa-fallback middleware serves /sw.js, shared embed fallback whitelist includes /sw.js — 静态 PWA SW 文件非 ESM import 所以 knip 漏识别 */
/* HomeOS Service Worker：离线壳缓存 + 非哈希静态资源 */
// 版本号变更即代表「旧缓存整体作废」：activate 会删掉非当前名的所有缓存。
const BUILD_REVISION = '__HOMEOS_RESOURCE_REVISION__'
const CACHE_SHELL = `homeos-shell-${BUILD_REVISION}`
const CACHE_STATIC = `homeos-static-${BUILD_REVISION}`
/** 3D 模型（GLB）单独一层：单件大、总量按字节设上限，超了从头淘汰。 */
const MODEL_CACHE_EPOCH = 'v1'
const CACHE_MODELS = `homeos-models-${MODEL_CACHE_EPOCH}`
const MODEL_PREFIXES = ['/static/models/library/', '/static/homeos/models/', '/static/models/materials/']
const MODEL_CACHE_MAX_BYTES = 300 * 1024 * 1024
/** 拿不到 content-length 时的保守估值，只用于 LRU 计量，不影响返回内容。 */
const MODEL_FALLBACK_BYTES = 2 * 1024 * 1024
const SHELL_URLS = ['/', '/index.html', '/manifest.json', '/logo/logo.svg']
/** 由 SW 接管的静态资源前缀：只有稳定 URL 的可替换素材。`/static/assets/` 是内容哈希产物，由 HTTP 缓存（no-cache + ETag）负责，见 fetch 处理器。 */
const STATIC_PREFIXES = [
  '/backgrounds/',
  '/sounds/',
  '/logo/',
  '/static/images/',
  // 内置字体 URL 带 `?v=<sha256>`，换字体文件即换 URL，缓存不会陈旧。
  '/fonts-static/',
]

self.addEventListener('install', (event) => {
  // 不再自动 skipWaiting：版本更新由客户端用户确认后通过 SKIP_WAITING 消息激活，避免新 SW 静默接管导致「旧页面 + 新缓存」的版本错配
  event.waitUntil(
    caches.open(CACHE_SHELL).then((cache) =>
      // 逐条 add，不用 addAll：addAll 全有或全无，任一 URL 404 就 reject，install 随之失败、SW 永远装不上（控制台刷 `Failed to execute 'addAll' on 'Cache'`）。
      Promise.all(
        SHELL_URLS.map((url) =>
          cache.add(url).catch((error) => {
            console.warn('[sw] precache skipped:', url, error)
          }),
        ),
      ),
    ),
  )
})

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    event.waitUntil(self.skipWaiting())
  }
})

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      // 先尽力接管已打开的页面：clients.claim() 只在 worker 处于 activating/activated 时合法，若在此期间它已被更新的版本取代（开发时 DevTools「Update on reload」、连续刷新或更新检查都会触发），会以 InvalidStateError("Only the active worker can claim clients") 拒绝。
      const claim = self.clients.claim().catch(() => undefined)
      try {
        const keys = await caches.keys()
        await Promise.all(
          keys
            .filter((k) => k !== CACHE_SHELL && k !== CACHE_STATIC && k !== CACHE_MODELS)
            .map((k) => caches.delete(k)),
        )
      } catch {
        /* 缓存清理失败不应阻塞激活 */
      }
      await claim
    })(),
  )
})

/** Cache API 不支持 206 Partial；res.ok 含 200–299，必须显式要求 200 */
function putIfCacheable(cache, request, res) {
  if (res.status !== 200 || request.headers.get('range')) return Promise.resolve()
  // 尊重服务端显式的 no-store：SPA 外壳（`/`、`/setup` 等）正是这样下发的。之前照样写缓存，会让每个访问过的 URL（含 query）都留下一个外壳副本，而旧外壳引用的是重建后已删除的 chunk —— 一旦离线兜底命中它就是白屏。
  if ((res.headers.get('cache-control') || '').includes('no-store')) return Promise.resolve()
  return cache.put(request, res.clone()).catch(() => undefined)
}

/** 保证 respondWith 永远拿到 Response；缓存未命中时不能返回 undefined。 */
function offlineFallbackResponse() {
  return new Response('HomeOS offline', {
    status: 503,
    statusText: 'Service Unavailable',
    headers: { 'Content-Type': 'text/plain; charset=utf-8' },
  })
}

async function matchShell(cache, request) {
  // navigate 到 `/?x` 时需忽略 search，才能命中 install 预热的 `/` / `/index.html`
  return (
    (await cache.match(request, { ignoreSearch: true })) ||
    (await cache.match('/index.html')) ||
    (await cache.match('/')) ||
    null
  )
}

function cacheThenNetwork(request, cacheName) {
  return caches.open(cacheName).then((cache) =>
    fetch(request)
      .then((res) => {
        putIfCacheable(cache, request, res)
        return res
      })
      .catch(() => matchShell(cache, request).then((hit) => hit || offlineFallbackResponse())),
  )
}

/** 模型缓存计量元数据：IndexedDB 持久化 url -> {size, order} 与总字节，写入/淘汰增量维护，避免每次 put 遍历全部 Cache 响应。 */
const MODEL_META_DB = 'homeos-model-cache-meta'
const MODEL_META_STORE = 'entries'
const MODEL_META_TOTAL_KEY = '__total__'
const MODEL_META_DB_VERSION = 1

let modelMetaDbPromise = null
let modelCacheMetaStatePromise = null
let modelCacheMutationTail = Promise.resolve()

function openModelMetaDb() {
  if (typeof indexedDB === 'undefined') return Promise.reject(new Error('IndexedDB unavailable'))
  if (modelMetaDbPromise) return modelMetaDbPromise
  modelMetaDbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(MODEL_META_DB, MODEL_META_DB_VERSION)
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(MODEL_META_STORE)) {
        req.result.createObjectStore(MODEL_META_STORE, { keyPath: 'key' })
      }
    }
    req.onsuccess = () => {
      const db = req.result
      db.onversionchange = () => {
        db.close()
        modelMetaDbPromise = null
        modelCacheMetaStatePromise = null
      }
      resolve(db)
    }
    req.onerror = () => {
      modelMetaDbPromise = null
      reject(req.error)
    }
  })
  return modelMetaDbPromise
}

function modelMetaRequest(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}

function withModelMetaStore(db, mode, run) {
  return new Promise((resolve, reject) => {
    let tx
    try {
      tx = db.transaction(MODEL_META_STORE, mode)
    } catch (error) {
      reject(error)
      return
    }
    const store = tx.objectStore(MODEL_META_STORE)
    let result
    Promise.resolve()
      .then(() => run(store))
      .then((value) => {
        result = value
      })
      .catch((error) => {
        try {
          tx.abort()
        } catch {
          /* ignore */
        }
        reject(error)
      })
    tx.oncomplete = () => resolve(result)
    tx.onerror = () => reject(tx.error)
    tx.onabort = () => reject(tx.error || new Error('model cache meta transaction aborted'))
  })
}

async function persistModelCacheMetaSnapshot(state) {
  if (!state.db) return
  try {
    await withModelMetaStore(state.db, 'readwrite', (store) => {
      store.clear()
      for (const [url, entry] of state.entries) {
        store.put({ key: url, size: entry.size, order: entry.order })
      }
      store.put({ key: MODEL_META_TOTAL_KEY, total: state.total, nextOrder: state.nextOrder })
    })
  } catch {
    /* 元数据持久化失败不阻塞模型响应，最坏情况是下次 SW 重启重新扫描一次 */
  }
}

async function persistModelCacheMetaEntries(state, upsertUrls, removedUrls = []) {
  if (!state.db) return
  try {
    await withModelMetaStore(state.db, 'readwrite', (store) => {
      for (const url of removedUrls) store.delete(url)
      for (const url of upsertUrls) {
        const entry = state.entries.get(url)
        if (entry) store.put({ key: url, size: entry.size, order: entry.order })
      }
      store.put({ key: MODEL_META_TOTAL_KEY, total: state.total, nextOrder: state.nextOrder })
    })
  } catch {
    /* 同上 */
  }
}

function cacheRequestUrl(request) {
  return typeof request === 'string' ? request : request.url
}

async function readModelResponseSize(cache, request) {
  try {
    const hit = await cache.match(request)
    const declared = Number(hit?.headers.get('content-length') || 0)
    if (declared > 0) return declared
  } catch {
    /* 忽略单条读取失败 */
  }
  return MODEL_FALLBACK_BYTES
}

async function scanModelCacheMetaState(cache, db) {
  const state = { db, entries: new Map(), total: 0, nextOrder: 1 }
  let requests = []
  try {
    requests = await cache.keys()
  } catch {
    requests = []
  }
  for (const request of requests) {
    const url = cacheRequestUrl(request)
    const size = await readModelResponseSize(cache, request)
    state.entries.set(url, { size, order: state.nextOrder++ })
    state.total += size
  }
  return state
}

async function initModelCacheMetaState(cache) {
  let db = null
  try {
    db = await openModelMetaDb()
  } catch {
    db = null
  }
  if (!db) return scanModelCacheMetaState(cache, null)
  let records = []
  try {
    records = await withModelMetaStore(db, 'readonly', (store) => modelMetaRequest(store.getAll()))
  } catch {
    records = []
  }
  const state = { db, entries: new Map(), total: 0, nextOrder: 1 }
  let totalRecordFound = false
  let storedTotal = 0
  for (const record of records || []) {
    if (!record || typeof record.key !== 'string') continue
    if (record.key === MODEL_META_TOTAL_KEY) {
      totalRecordFound = true
      storedTotal = Number(record.total) || 0
      state.nextOrder = Math.max(1, Number(record.nextOrder) || 1)
      continue
    }
    const size = Number(record.size) > 0 ? Number(record.size) : MODEL_FALLBACK_BYTES
    const order = Number(record.order) || state.nextOrder++
    state.entries.set(record.key, { size, order })
    if (order >= state.nextOrder) state.nextOrder = order + 1
  }
  let requests = []
  try {
    requests = await cache.keys()
  } catch {
    requests = []
  }
  const cacheRequestsByUrl = new Map()
  for (const request of requests) cacheRequestsByUrl.set(cacheRequestUrl(request), request)
  // 以 Cache 实际条目为准校准元数据：清掉已被外部删除的旧条目，补记旧版本 SW 写入的无元数据条目。
  let changed = !totalRecordFound
  for (const [url, entry] of state.entries) {
    if (cacheRequestsByUrl.has(url)) state.total += entry.size
    else {
      state.entries.delete(url)
      changed = true
    }
  }
  if (state.total !== storedTotal) changed = true
  for (const [url, request] of cacheRequestsByUrl) {
    if (state.entries.has(url)) continue
    const size = await readModelResponseSize(cache, request)
    state.entries.set(url, { size, order: state.nextOrder++ })
    state.total += size
    changed = true
  }
  if (changed) await persistModelCacheMetaSnapshot(state)
  return state
}

function getModelCacheMetaState(cache) {
  if (!modelCacheMetaStatePromise) {
    modelCacheMetaStatePromise = initModelCacheMetaState(cache).catch(() =>
      scanModelCacheMetaState(cache, null),
    )
  }
  return modelCacheMetaStatePromise
}

function enqueueModelCacheMutation(task) {
  const next = modelCacheMutationTail.then(task, task)
  modelCacheMutationTail = next.catch(() => undefined)
  return next
}

/** 模型 GLB 的缓存优先策略。 */
function modelCacheFirst(request) {
  return caches.open(CACHE_MODELS).then(async (cache) => {
    const cached = await cache.match(request)
    if (cached) return cached
    const res = await fetch(request)
    if (res.status === 200) {
      const declaredLength = res.headers.get('content-length')
      const stored = await cache.put(request, res.clone()).then(
        () => true,
        () => false,
      )
      if (stored) {
        await enqueueModelCacheMutation(async () => {
          const state = await getModelCacheMetaState(cache)
          const url = cacheRequestUrl(request)
          const declared = Number(declaredLength || 0)
          const size = declared > 0 ? declared : MODEL_FALLBACK_BYTES
          const existing = state.entries.get(url)
          if (existing) state.total -= existing.size
          state.entries.set(url, { size, order: state.nextOrder++ })
          state.total += size
          await persistModelCacheMetaEntries(state, [url])
          await trimModelCache(cache)
        }).catch(() => undefined)
      }
    }
    return res
  })
}

/** 按字节上限 FIFO 淘汰：元数据记录写入顺序，只删最旧条目到 80% 以下；不再遍历全部 Cache 响应。 */
async function trimModelCache(cache) {
  const state = await getModelCacheMetaState(cache)
  if (state.total <= MODEL_CACHE_MAX_BYTES) return
  const sorted = [...state.entries.entries()].sort((a, b) => a[1].order - b[1].order)
  const removedUrls = []
  for (const [url, entry] of sorted) {
    if (state.total <= MODEL_CACHE_MAX_BYTES * 0.8) break
    await cache.delete(url).catch(() => undefined)
    state.entries.delete(url)
    state.total -= entry.size
    removedUrls.push(url)
  }
  if (state.total < 0) state.total = 0
  if (removedUrls.length) await persistModelCacheMetaEntries(state, [], removedUrls)
}

function staleWhileRevalidate(request, cacheName) {
  return caches.open(cacheName).then(async (cache) => {
    const cached = await cache.match(request)
    const network = fetch(request)
      .then((res) => {
        putIfCacheable(cache, request, res)
        return res
      })
      .catch(() => null)
    if (cached) return cached
    const fromNetwork = await network
    if (fromNetwork) return fromNetwork
    const shell = await matchShell(cache, request)
    return shell || offlineFallbackResponse()
  })
}

self.addEventListener('fetch', (event) => {
  const { request } = event
  if (request.method !== 'GET') return
  const url = new URL(request.url)
  if (url.origin !== self.location.origin) return
  if (url.pathname.startsWith('/api/')) return
  // Range 请求（音视频/大文件 seek）直接走网络，避免缓存 206
  if (request.headers.get('range')) return

  /** 只接管「非哈希」静态资源（图片 / 音效 / 户型图等）。 */
  if (STATIC_PREFIXES.some((prefix) => url.pathname.startsWith(prefix))) {
    event.respondWith(staleWhileRevalidate(request, CACHE_STATIC))
    return
  }

  // 模型带批次键才接管：键变了 URL 就变，命中即返回，不再发条件请求。
  if (url.searchParams.get('v') && MODEL_PREFIXES.some((prefix) => url.pathname.startsWith(prefix))) {
    event.respondWith(modelCacheFirst(request).catch(() => fetch(request)))
    return
  }

  if (request.mode === 'navigate' || SHELL_URLS.includes(url.pathname)) {
    event.respondWith(cacheThenNetwork(request, CACHE_SHELL))
  }
})

/** Web Push 前台展示 */
self.addEventListener('push', (event) => {
  let payload = { title: 'HomeOS', body: '新通知', icon: '/logo/logo.svg' }
  try {
    if (event.data) {
      const parsed = event.data.json()
      payload = {
        title: parsed.title || payload.title,
        body: parsed.body || payload.body,
        icon: parsed.icon || payload.icon,
      }
    }
  } catch {
    try {
      payload.body = event.data ? event.data.text() : payload.body
    } catch {
      /* ignore */
    }
  }
  event.waitUntil(
    self.registration.showNotification(payload.title, {
      body: payload.body,
      icon: payload.icon,
      badge: payload.icon,
      data: { url: '/' },
    }),
  )
})

self.addEventListener('notificationclick', (event) => {
  event.notification.close()
  const target = (event.notification.data && event.notification.data.url) || '/'
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clients) => {
      for (const client of clients) {
        if ('focus' in client) {
          client.navigate?.(target)
          return client.focus()
        }
      }
      if (self.clients.openWindow) return self.clients.openWindow(target)
    }),
  )
})
