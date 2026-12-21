import { createGeometryPersistentCache } from './cache'
import { createContactShadowPersistentCache } from '../plan/contact-shadow-cache'
import { contactShadowPreparationKey } from '../plan/contact-shadow-cache'
import { createReflectionPersistentCache } from '../reflection/reflection'
import { createScenePersistentCache, scenePreparationKey } from './cache'
import { isLegacyEmbedStageLighting } from '../scene/stage-lighting-mode'
import { createLoadTiming } from '@/studio/bridge/scene/load-timing'
import { createDashboardFonts } from '@/studio/shared/dashboard-fonts'
import { onPermanentPageHide } from '@/studio/runtime/core/page-disposal'
import { STUDIO_RANGE_SCENE_ID } from '@/studio/shared/scene/studio-light-ranges'

const STAGE_MODULE_PATH = '/api/v1/modules/interaction3d/core/stage.js'

/** 舞台模块 URL 必须与 stage.html 里 `<link rel="modulepreload">` 的 href 逐字一致（含 `?v=`）：模块映射按完整 URL 去重，裸路径会让预加载白费、再下载一遍 stage.js。 */
function preloadedStageModuleUrl(env: typeof globalThis = globalThis) {
  const preloadLink = env.document?.querySelector<HTMLLinkElement>(
    `link[rel="modulepreload"][href^="${STAGE_MODULE_PATH}"]`,
  )
  return preloadLink?.getAttribute('href') || STAGE_MODULE_PATH
}

/** 首批模型下载时才会按需 import 的加载器链：提前 modulepreload，第一份 GLB 到达时无需再等一轮模块往返。 */
const STAGE_LOADER_MODULES = [
  '/static/vendor/three/0.188.0/GLTFLoader.js',
  '/static/vendor/three/0.188.0/BufferGeometryUtils.js',
  '/static/vendor/three/0.188.0/SkeletonUtils.js',
]

function preloadStageLoaderModules(env: typeof globalThis) {
  const head = env.document?.head
  if (!head) return
  for (const href of STAGE_LOADER_MODULES) {
    if (head.querySelector(`link[rel="modulepreload"][href="${href}"]`)) continue
    const link = env.document.createElement('link')
    link.rel = 'modulepreload'
    link.href = href
    head.append(link)
  }
}

/** 宿主仪表盘字体：与草稿往返并行加载，建场景前等它，名牌 / 电视画面首帧即用新字体。 */
function loadStageFonts(env: typeof globalThis, searchParams: URLSearchParams) {
  const root = env.document?.documentElement
  if (!searchParams.has('fontChinese') || !root) {
    return { promise: Promise.resolve(), dispose: () => {} }
  }
  const fonts = createDashboardFonts(root, { env, onError: (error) => env.console?.warn?.(error.message) })
  // 永久离页时主动释放字体控制器：中止尚未完成的字体下载，避免主动取消被误判为加载失败。
  onPermanentPageHide(env as unknown as EventTarget, () => fonts.dispose())
  let disposed = false
  return {
    promise: Promise.resolve(
      fonts.apply({
        chinese: searchParams.get('fontChinese') || 'device',
        latin: searchParams.get('fontLatin') || 'device',
      }),
    ),
    dispose: () => {
      if (disposed) return
      disposed = true
      fonts.dispose()
    },
  }
}

/** 加载舞台模块，失败时**换一个 URL 重试一次**。**preload 失败污染**：`stage.html` 里有 `<link rel="modulepreload" href="…stage.js?v=X">`。 */
/** 把「舞台程序起不来」告诉宿主（上游 `3D-S02`）。 */
function reportStageStartupFailure(env: typeof globalThis, error: any) {
  try {
    const parentWindow = env.parent as any
    if (!parentWindow || parentWindow === env) return
    parentWindow.postMessage(
      {
        channel: 'hb-i3d-v1',
        type: 'runtime-diagnostic',
        code: '3D-S02',
        message: error?.message || '',
      },
      env.location.origin,
    )
  } catch {
    /* 诊断上报 best-effort：跨域或已卸载时投递失败不应影响主流程 */
  }
}

function loadStageModule(env: typeof globalThis = globalThis) {
  const url = preloadedStageModuleUrl(env)
  return import(/* @vite-ignore */ url).catch(() =>
    import(/* @vite-ignore */ `${url}${url.includes('?') ? '&' : '?'}retry=1`).catch((retryError: any) => {
      // 两次都失败才算「程序未能启动」：第一次失败常常只是 preload 污染。
      reportStageStartupFailure(env, retryError)
      throw retryError
    }),
  )
}

function beginStageStartup({
  env: env = globalThis,
  loadModule: loadModule = () => loadStageModule(env),
  createCache: createCache = createScenePersistentCache,
} = {}) {
  const configuredStagePath = (env as { HABridgeEmbed?: { path?: unknown } }).HABridgeEmbed?.path
  if (
    env.location?.pathname !== '/api/v1/modules/interaction3d/stage.html' &&
    // 嵌入方可用 HABridgeEmbed.path 指定舞台入口；两者都不匹配就不启动预热。
    (!configuredStagePath || env.location?.pathname !== configuredStagePath)
  )
    return null
  createLoadTiming('stage', env)('stage-startup-begin')
  const searchParams = new URLSearchParams(env.location.search),
    sceneId = searchParams.get('sceneId') || '',
    projectId = searchParams.get('projectId') || '',
    scenePath =
      sceneId === STUDIO_RANGE_SCENE_ID
        ? '/studio3d?projectId=' + encodeURIComponent(projectId)
        : '/modules/interaction3d/scenes/' +
          encodeURIComponent(sceneId) +
          '/current?projectId=' +
          encodeURIComponent(projectId),
    cache = createCache({ env }),
    // 场景准备缓存只认用户与项目；HA 离线时灯光历史作用域为空，后端另给一个稳定的缓存作用域。
    lightHistoryScope =
      env.document.body?.dataset.i3dSceneCacheScope || env.document.body?.dataset.i3dLightHistoryScope,
    // 构建版本进缓存键：引擎升级后旧的场景/几何准备结果自动失效（带 `?v=` 的舞台模块 URL 随构建变化）。
    studioAppSource = preloadedStageModuleUrl(env),
    preparationKey = scenePreparationKey(lightHistoryScope, projectId, sceneId, studioAppSource)
  cache.preload(preparationKey)
  const geometryCache = createGeometryPersistentCache({
    env: env,
    key: preparationKey,
  })
  geometryCache.preload()
  const furnitureCache = createGeometryPersistentCache({
    env: env,
    key: preparationKey ? JSON.stringify(['furniture-batches-v1', preparationKey]) : '',
  })
  furnitureCache.preload()
  const shadowCacheKey = contactShadowPreparationKey(lightHistoryScope, projectId, sceneId, studioAppSource, {
      legacy: searchParams.get('shadow-cache') === 'legacy',
    }),
    shadowCache = createContactShadowPersistentCache({
      env: env,
      key: shadowCacheKey,
    })
  shadowCache.preload()
  const reflectionCache = isLegacyEmbedStageLighting(searchParams)
    ? createReflectionPersistentCache({
        env: env,
        key: preparationKey,
      })
    : null
  reflectionCache?.preload()
  // 场景预读可取消（上游 `cancelSceneRead`）：页面被隐藏/卸载时不该继续白占带宽；`pageshow.persisted` 回来再重新发起。
  const sceneReadController = new AbortController()
  let sceneReadFinished = false
  const sceneReadOwners = (env as any).__homeosStageSceneReads || new Set<AbortController>()
  ;(env as any).__homeosStageSceneReads = sceneReadOwners
  sceneReadOwners.add(sceneReadController)
  const finishSceneRead = () => {
    sceneReadFinished = true
    sceneReadOwners.delete(sceneReadController)
  }
  const cancelSceneRead = () => {
    if (sceneReadFinished) return
    sceneReadOwners.delete(sceneReadController)
    sceneReadController.abort(Object.assign(new Error('场景预读已取消'), { name: 'AbortError' }))
  }
  const onPageShow = () => {
    // bfcache 恢复：旧请求已被 abort，标记收尾即可（不整页重载，见 display 恢复口径）。
    finishSceneRead()
  }
  env.addEventListener?.('pagehide', cancelSceneRead)
  env.addEventListener?.('pageshow', onPageShow)
  const preparationResponse = env.fetch('/api/v1' + scenePath, {
    cache: 'no-store',
    credentials: 'same-origin',
    signal: sceneReadController.signal,
  })
  preparationResponse.then(finishSceneRead, finishSceneRead)
  preparationResponse.catch(() => {})
  const stageModule = loadModule()
  preloadStageLoaderModules(env)
  const stageFonts = loadStageFonts(env, searchParams)
  stageModule.catch(() => {})
  const dispose = () => {
    env.removeEventListener?.('pagehide', cancelSceneRead)
    env.removeEventListener?.('pageshow', onPageShow)
    cancelSceneRead()
    stageFonts.dispose()
  }
  return {
    path: scenePath,
    response: preparationResponse,
    module: stageModule,
    cache: cache,
    key: preparationKey,
    geometryCache: geometryCache,
    furnitureCache: furnitureCache,
    shadowCache: shadowCache,
    reflectionCache: reflectionCache,
    fontReady: stageFonts.promise,
    dispose,
  }
}

export type StageStartup = NonNullable<ReturnType<typeof beginStageStartup>>

/** 惰性缓存：模块求值期不再发起场景预读 / 舞台模块 import，进入舞台路由时再由 ensureStageStartup 触发。 */
let stageStartupState: StageStartup | null | undefined

/**
 * 取当前舞台启动状态（首次访问时按当前地址惰性初始化；非舞台路由返回 null 并缓存，
 * 避免在普通页面产生任何预读请求）。
 */
export function getStageStartup(env: typeof globalThis = globalThis): StageStartup | null {
  if (stageStartupState === undefined) {
    stageStartupState = beginStageStartup({ env })
  }
  return stageStartupState
}

/** 进入舞台路由时提前触发场景 / 舞台模块预读；非舞台路由为 no-op。 */
export function ensureStageStartup(env: typeof globalThis = globalThis): StageStartup | null {
  return getStageStartup(env)
}

/** 释放舞台预读（取消未完成的场景请求、摘掉页面监听与字体控制器），并允许下次进入重新开始。 */
export function teardownStageStartup(): void {
  const startup = stageStartupState
  stageStartupState = undefined
  if (!startup) return
  try {
    startup.dispose()
  } catch {
    /* 清理期失败无需处理：继续走后续回收 */
  }
}
