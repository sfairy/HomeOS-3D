import { registerImageComponent } from './image'
import { registerFloorplanAutoDiagramComponent } from './floorplan-auto-diagram'
import { registerPanelFrameComponent } from './panel-frame'
import { renderEventLogWall } from './event-log-wall'
import { buttonComponentRenderers } from './button-renderers'
import { navigationComponentRenderer } from './navigation-button'
import { renderPercentageBarControl } from './percentage-bar'
import type { RenderPropertyBag, ComponentControllerHooks } from './render-primitives'

export type { RenderPropertyBag, ComponentControllerHooks }

/** 一族的注册入口：拿到 `registerComponent` 后把该族所有类型注册进去。 */
type ComponentFamilyRegister = (registerComponent: (type: any, def: any) => void) => void

/**
 * 组件族 → 动态加载器。键是「族」，值是 `import()`，模块默认导出一个注册函数。
 * 每个族一个 chunk：不用的族不会下载、不会执行。
 */
const componentFamilyLoaders: Record<string, () => Promise<{ default: ComponentFamilyRegister }>> = {
  'presence-sensor': () => import('./presence-sensor'),
  climate: () => import('./climate'),
  camera: () => import('./camera'),
  'vacuum-map': () => import('./vacuum-map'),
  clock: () => import('./clock'),
  weather: () => import('./weather'),
  'line-chart': () => import('./line-chart'),
  'scene-mode': () => import('./scene-mode'),
}

/** 体积极小、几乎每个场景都用的注册（留在同步路径上，避免为几行代码多一次往返）。 */
export function installRegistryComponents(registerComponent: (type: any, def: any) => void) {
  registerImageComponent(registerComponent)
  registerFloorplanAutoDiagramComponent(registerComponent)
  registerPanelFrameComponent(registerComponent)
  registerComponent('event-log-wall', {
    render: renderEventLogWall,
  })
  registerComponent('icon-button', buttonComponentRenderers)
  registerComponent('device-button', buttonComponentRenderers)
  registerComponent('navigation-button', {
    render: navigationComponentRenderer,
  })
  registerComponent('percentage-bar', {
    render: renderPercentageBarControl,
  })
}

const loadedFamilies = new Set<string>()
/** 在途加载 Promise：await 完成前占位，避免并发 boot/setDocument 双载同一族 */
const loadingFamilies = new Map<string, Promise<void>>()

/**
 * 并发加载组件族并注册。
 *
 * - 不传 `families` 时加载全部（编辑器可以插入任意类型，必须全量）；
 * - 传了就只加载这些族（展示端可以按草稿里实际出现的类型裁剪）；
 * - 同一个族只会加载/注册一次。
 *
 * 返回**本次真正新加载**的族：调用方据此判断「要不要补一次渲染」，
 * 已经就绪的重复调用不会带来额外重排。
 */
export async function loadComponentFamilies(
  registerComponent: (type: any, def: any) => void,
  families?: Iterable<string>,
): Promise<string[]> {
  const requested = families ? [...new Set(families)] : Object.keys(componentFamilyLoaders)
  const loadedNow: string[] = []
  await Promise.all(
    requested.map(async (family) => {
      const loader = componentFamilyLoaders[family]
      if (!loader || loadedFamilies.has(family)) return
      let inflight = loadingFamilies.get(family)
      if (!inflight) {
        inflight = (async () => {
          const registerFamily = (await loader()).default
          registerFamily(registerComponent)
          loadedFamilies.add(family)
        })().finally(() => {
          loadingFamilies.delete(family)
        })
        loadingFamilies.set(family, inflight)
        await inflight
        loadedNow.push(family)
        return
      }
      await inflight
    }),
  )
  // 诊断用：族是按需 chunk，光看 network 看不出「下载的是哪一族」（文件名是 shared-*），
  // 所以把实际加载的族打点到 performance 时间线，供性能诊断读取。
  for (const family of loadedNow) markComponentFamily(family)
  return loadedNow
}

function markComponentFamily(family: string) {
  typeof performance === 'undefined' || performance.mark?.(`homeos:component-family:${family}`)
}

export {
  componentFamilyByType,
  componentFamiliesForDocument,
  componentFamiliesForTypes,
} from './component-families'
