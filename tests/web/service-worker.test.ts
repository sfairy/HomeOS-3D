import { readFileSync } from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import { describe, expect, it } from 'vitest'

const swSource = readFileSync(path.resolve(import.meta.dirname, '../../homeos/frontend/public/sw.js'), 'utf8')

class FakeResponse {
  status: number
  headers: Map<string, string>
  body: string
  constructor(body = '', init: { status?: number; headers?: Record<string, string> } = {}) {
    this.status = init.status ?? 200
    this.body = body
    this.headers = new Map(Object.entries(init.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v]))
  }
  clone() {
    return new FakeResponse(this.body, { status: this.status, headers: Object.fromEntries(this.headers) })
  }
}

class FakeCache {
  entries = new Map<string, FakeResponse>()
  addCalls: string[] = []
  putCalls: string[] = []
  failAddUrls = new Set<string>()
  async add(url: string) {
    this.addCalls.push(url)
    if (this.failAddUrls.has(url)) throw new Error(`404 ${url}`)
  }
  async put(request: string | { url: string }, response: FakeResponse) {
    const key = typeof request === 'string' ? request : request.url
    this.putCalls.push(key)
    this.entries.set(key, response)
  }
  async match(request: string | { url: string }) {
    const key = typeof request === 'string' ? request : request.url
    return this.entries.get(key) ?? this.entries.get(new URL(key).pathname)
  }
  async delete(request: string | { url: string }) {
    const key = typeof request === 'string' ? request : request.url
    return this.entries.delete(key)
  }
  async keys() {
    return [...this.entries.keys()].map((url) => ({ url }))
  }
}

function loadServiceWorker(options: { fetchImpl?: (request: any) => Promise<any> } = {}) {
  const handlers = new Map<string, (event: any) => void>()
  const cachesByName = new Map<string, FakeCache>()
  const deletedCaches: string[] = []
  let claimCalls = 0
  let skipWaitingCalls = 0
  let fetchCalls = 0
  const makeCache = (name: string) => {
    let cache = cachesByName.get(name)
    if (!cache) {
      cache = new FakeCache()
      cachesByName.set(name, cache)
    }
    return cache
  }
  const caches = {
    async open(name: string) {
      return makeCache(name)
    },
    async keys() {
      return [...cachesByName.keys()]
    },
    async delete(name: string) {
      deletedCaches.push(name)
      return cachesByName.delete(name)
    },
  }
  const selfObject: Record<string, any> = {
    location: { origin: 'https://homeos.test' },
    clients: {
      async claim() {
        claimCalls += 1
      },
    },
    async skipWaiting() {
      skipWaitingCalls += 1
    },
    addEventListener(type: string, handler: (event: any) => void) {
      handlers.set(type, handler)
    },
    registration: { showNotification: async () => undefined },
  }
  const context = vm.createContext({
    self: selfObject,
    caches,
    fetch: (request: any) => {
      fetchCalls += 1
      return options.fetchImpl ? options.fetchImpl(request) : Promise.resolve(new FakeResponse('network'))
    },
    Response: FakeResponse,
    URL,
    Promise,
    console,
    setTimeout,
    clearTimeout,
    Error,
    Map,
    Set,
    Object,
    Array,
    Number,
    String,
    JSON,
    Math,
  })
  new vm.Script(swSource, { filename: 'sw.js' }).runInContext(context)
  return {
    handlers,
    cachesByName,
    makeCache,
    deletedCaches,
    fetchCalls: () => fetchCalls,
    claimCalls: () => claimCalls,
    skipWaitingCalls: () => skipWaitingCalls,
  }
}

function dispatch(sw: ReturnType<typeof loadServiceWorker>, type: string, event: Record<string, any>) {
  const handler = sw.handlers.get(type)
  if (!handler) throw new Error(`missing handler ${type}`)
  const waitUntil: Promise<unknown>[] = []
  const respondWith: Promise<unknown>[] = []
  handler({
    ...event,
    waitUntil: (promise: Promise<unknown>) => waitUntil.push(promise),
    respondWith: (promise: Promise<unknown>) => respondWith.push(promise),
  })
  return { waitUntil, respondWith }
}

function requestFor(url: string, init: { method?: string; range?: string; noV?: boolean } = {}) {
  const { method = 'GET', range, noV } = init
  return {
    method,
    url: noV ? `${url}?stripped=1` : url,
    mode: 'no-cors',
    headers: { get: (name: string) => (name.toLowerCase() === 'range' ? range ?? null : null) },
  }
}

describe('service worker install/activate', () => {
  it('precaches shell URLs and tolerates per-URL failures', async () => {
    const sw = loadServiceWorker()
    const shell = sw.makeCache(`homeos-shell-__HOMEOS_RESOURCE_REVISION__`)
    shell.failAddUrls.add('/manifest.json')
    const { waitUntil } = dispatch(sw, 'install', {})
    await Promise.all(waitUntil)
    expect(shell.addCalls).toEqual(['/', '/index.html', '/manifest.json', '/logo/logo.svg'])
  })

  it('deletes stale caches on activate while keeping current caches', async () => {
    const sw = loadServiceWorker()
    sw.cachesByName.set('homeos-shell-old', new FakeCache())
    sw.cachesByName.set('homeos-models-v1', new FakeCache())
    const { waitUntil } = dispatch(sw, 'activate', {})
    await Promise.all(waitUntil)
    expect(sw.deletedCaches).toEqual(['homeos-shell-old'])
    expect(sw.claimCalls()).toBe(1)
  })

  it('acknowledges SKIP_WAITING messages', async () => {
    const sw = loadServiceWorker()
    const { waitUntil } = dispatch(sw, 'message', { data: { type: 'SKIP_WAITING' } })
    await Promise.all(waitUntil)
    expect(sw.skipWaitingCalls()).toBe(1)
  })
})

describe('service worker fetch routing', () => {
  it('ignores non-GET, API, cross-origin, range, and untracked URLs', () => {
    const sw = loadServiceWorker()
    for (const [url, init] of [
      ['https://homeos.test/api/v1/entities', { method: 'POST' }],
      ['https://homeos.test/api/v1/entities', {}],
      ['https://other.test/static/assets/a.js', {}],
      ['https://homeos.test/static/assets/a.js', { range: 'bytes=0-10' }],
      ['https://homeos.test/static/assets/hash.js', {}],
    ] as const) {
      const { respondWith } = dispatch(sw, 'fetch', { request: requestFor(url, init) })
      expect(respondWith).toHaveLength(0)
    }
  })

  it('stale-while-revalidate does not cache responses marked no-store', async () => {
    const sw = loadServiceWorker({
      fetchImpl: async () =>
        new FakeResponse('asset', { status: 200, headers: { 'Cache-Control': 'no-store' } }),
    })
    const { respondWith } = dispatch(sw, 'fetch', {
      request: requestFor('https://homeos.test/sounds/ding.mp3'),
    })
    expect(respondWith).toHaveLength(1)
    const result = (await respondWith[0]) as FakeResponse
    expect(result.body).toBe('asset')
    await new Promise((resolve) => setTimeout(resolve, 0))
    const staticCache = sw.cachesByName.get('homeos-static-__HOMEOS_RESOURCE_REVISION__')
    expect(staticCache?.putCalls ?? []).not.toContain('https://homeos.test/sounds/ding.mp3')
  })

  it('caches cacheable 200 static responses', async () => {
    const sw = loadServiceWorker({
      fetchImpl: async () => new FakeResponse('asset', { status: 200 }),
    })
    const { respondWith } = dispatch(sw, 'fetch', {
      request: requestFor('https://homeos.test/fonts-static/a.woff2'),
    })
    await respondWith[0]
    await new Promise((resolve) => setTimeout(resolve, 0))
    const staticCache = sw.cachesByName.get('homeos-static-__HOMEOS_RESOURCE_REVISION__')
    expect(staticCache?.putCalls).toContain('https://homeos.test/fonts-static/a.woff2')
  })

  it('serves versioned model requests cache-first and falls back to network', async () => {
    const sw = loadServiceWorker({
      fetchImpl: async () => new FakeResponse('glb', { status: 200, headers: { 'content-length': '3' } }),
    })
    const url = 'https://homeos.test/static/3d-studio/models/chair.glb?v=abc'
    const { respondWith } = dispatch(sw, 'fetch', { request: requestFor(url) })
    const first = (await respondWith[0]) as FakeResponse
    expect(first.body).toBe('glb')
    expect(sw.fetchCalls()).toBe(1)
    const cached = sw.cachesByName.get('homeos-models-v1')
    expect(cached?.entries.has(url)).toBe(true)

    const second = dispatch(sw, 'fetch', { request: requestFor(url) })
    const again = (await second.respondWith[0]) as FakeResponse
    expect(again.body).toBe('glb')
    expect(sw.fetchCalls()).toBe(1)
  })
})
