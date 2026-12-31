/** 展示页启动期预取层：在 3D 引导模块求值前，把草稿与资源清单的请求先发出去。预取缓存（`requestsByKey`）与在途请求在 teardown 时清空/中断，避免把上一个项目的草稿响应交给下一个视图（`take()` 是「取走即删」，重入时重新预取即可）。 */
export type DisplayStartupRecord = {
  controller: AbortController
  result: Promise<{ response: Response; payload: any }>
  started: number
}

let disposeActiveStartup: (() => void) | null = null

/** 起一次展示页预取（重复调用会先回收上一次）。非展示路径下是空操作。 */
export function bootDisplayStartup(): void {
  teardownDisplayStartup()

  const basePath = location.pathname
  if (!basePath.startsWith('/homeos/') && !basePath.startsWith('/display/')) return
  let projectName
  try {
    projectName = decodeURIComponent(basePath.slice(basePath.indexOf('/', 1) + 1)).trim()
  } catch {
    return
  }
  if (!projectName) return
  const requestsByKey = new Map<string, DisplayStartupRecord>(),
    activeControllerSet = new Set<AbortController>()
  let isDisposed = false
  const canonicalKey = (endpoint: string) => endpoint.replace(/\?_=[0-9]+$/, '')
  const loadEndpoint = (endpoint: string, options: { conditional?: boolean; skipIfExists?: boolean } = {}) => {
    if (isDisposed) return null
    const key = canonicalKey(endpoint)
    if (requestsByKey.has(key)) {
      if (options.skipIfExists === false) return requestsByKey.get(key)
      return requestsByKey.get(key)
    }
    const abortController = new AbortController(),
      abortTimer = setTimeout(() => abortController.abort(), 20000)
    activeControllerSet.add(abortController)
    // 草稿与素材清单是稳定文档：保留浏览器缓存并让 ETag/304 决定是否重下；其它启动请求仍带时间戳绕缓存，避免读到上个项目的状态。
    const conditionalRequest =
      options.conditional ??
      (/^\/projects\/[^/?#]+\/draft(?:\?|$)/.test(endpoint) || ['/assets/builtin'].includes(endpoint))
    const pendingResult = (async () => {
      try {
        const fetchResponse = await fetch(
            conditionalRequest ? `/api/v1${endpoint}` : `/api/v1${endpoint}?_=${Date.now()}`,
            {
              cache: conditionalRequest ? 'default' : 'no-store',
              headers: {
                'Cache-Control': 'no-cache',
              },
              signal: abortController.signal,
            },
          ),
          payload =
            fetchResponse.status === 204
              ? null
              : await fetchResponse.json().catch((parseError) => {
                  if (abortController.signal.aborted) throw parseError
                  return {}
                })
        return {
          response: fetchResponse,
          payload: payload,
        }
      } finally {
        clearTimeout(abortTimer)
        activeControllerSet.delete(abortController)
      }
    })()
    pendingResult.catch(() => {})
    const requestRecord: DisplayStartupRecord = {
      controller: abortController,
      result: pendingResult,
      started: Date.now(),
    }
    requestsByKey.set(key, requestRecord)
    return requestRecord
  }
  const prefilledRecords = new Set<DisplayStartupRecord>()
  const prefillInteraction3dAccess = (draftPayload: any) => {
    const grant = draftPayload?.initialInteraction3dAccess
    if (!grant || grant.allowed !== true || grant.feature !== 'module.3d_interaction') return false
    const validForSeconds = Number(grant.validForSeconds)
    if (!Number.isFinite(validForSeconds) || validForSeconds <= 0 || validForSeconds > 60) return false
    const existing = requestsByKey.get('/modules/interaction3d/access')
    if (existing) {
      prefilledRecords.delete(existing)
      requestsByKey.delete('/modules/interaction3d/access')
    }
    const response = new Response(JSON.stringify(grant), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    })
    const record: DisplayStartupRecord = {
      controller: new AbortController(),
      result: Promise.resolve({ response, payload: grant }),
      started: Date.now(),
    }
    prefilledRecords.add(record)
    requestsByKey.set('/modules/interaction3d/access', record)
    return true
  }
  const handlePageHide = () => {
    isDisposed = true
    for (const controller of activeControllerSet) controller.abort()
    for (const record of prefilledRecords) record.controller.abort()
    prefilledRecords.clear()
    requestsByKey.clear()
  }
  window.HomeOSDisplayStartup = {
    take(requestUrl: string) {
      const cacheKey = canonicalKey(requestUrl),
        cachedRecord = requestsByKey.get(cacheKey)
      requestsByKey.delete(cacheKey)
      return (cachedRecord as any) || null
    },
    discard: handlePageHide,
  }
  window.addEventListener('pagehide', handlePageHide, {
    once: true,
  })
  const startDraftPrefetch = (projectId: string) => {
    loadEndpoint(`/projects/${encodeURIComponent(projectId)}/draft?display_assets=1`)
      ?.result.then(({ response, payload }: any) => {
        if (!response?.ok) return
        if (!prefillInteraction3dAccess(payload)) {
          // 草稿内没有可用初始授权时单独预取授权接口。
          prefilledRecords.delete(requestsByKey.get('/modules/interaction3d/access') as any)
          loadEndpoint('/modules/interaction3d/access', { conditional: false })
        }
      })
      .catch(() => {})
  }
  basePath.startsWith('/homeos/')
    ? loadEndpoint('/projects')
        ?.result.then(({ response: response, payload: draftPayload }: any) => {
          if (!response.ok) return
          const matchedProjects = (draftPayload?.items || []).filter(
            (projectEntry: any) => projectEntry.name === projectName,
          )
          matchedProjects.length === 1 && matchedProjects[0].id && startDraftPrefetch(matchedProjects[0].id)
        })
        .catch(() => {})
    : startDraftPrefetch(projectName)
  loadEndpoint('/assets/builtin')

  disposeActiveStartup = () => {
    window.removeEventListener('pagehide', handlePageHide)
    isDisposed = true
    for (const controller of activeControllerSet) controller.abort()
    for (const record of prefilledRecords) record.controller.abort()
    prefilledRecords.clear()
    requestsByKey.clear()
  }
}

/** 回收预取层：中断在途请求、清空缓存、撤下全局契约。 */
export function teardownDisplayStartup(): void {
  const dispose = disposeActiveStartup
  disposeActiveStartup = null
  dispose?.()
  delete (window as any).HomeOSDisplayStartup
}
