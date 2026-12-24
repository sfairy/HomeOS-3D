/** 天气地面投影的场景侧计算：从 `mountStage()` 闭包切出 —— 地板包围盒收集与「按 `sceneRevision` + 场景根缓存」的包围盒工厂。相机姿态追踪器与发送器装配仍留在宿主，这里只管「求当前地板包围盒」。 */

import type { WeatherGroundBounds } from './weather-ground'

/** 包围盒计算只需要节点上的这几个字段（`three` 本身在这里是 any，没必要为它引入类型依赖）。 */
type WeatherGroundSceneNode = {
  isMesh?: boolean
  geometry?: unknown
  userData?: {
    regionReceiverKind?: string
    exportRole?: string
    environmentEffect?: unknown
  }
  expandByObject?: (node: WeatherGroundSceneNode) => void
  updateWorldMatrix?: (updateParents: boolean, updateChildren: boolean) => void
  traverse?: (visit: (node: WeatherGroundSceneNode) => void) => void
}

function collectWeatherGroundBox(three: any, sceneRoot: WeatherGroundSceneNode) {
  const box = new three.Box3()
  const floorBox = new three.Box3()
  sceneRoot.updateWorldMatrix?.(true, true)
  sceneRoot.traverse?.((traversedNode) => {
    if (traversedNode.userData?.regionReceiverKind === 'floor') floorBox.expandByObject(traversedNode)
  })
  if (!floorBox.isEmpty()) return floorBox
  // 没有楼层地板网格（庭院 / 无地板户型）时退到「整棵场景减去装饰层」。
  sceneRoot.traverse?.((sceneNode) => {
    if (!sceneNode.isMesh || !sceneNode.geometry) return
    const exportRole = sceneNode.userData?.exportRole
    if (exportRole === 'background' || exportRole === 'grid' || exportRole === 'outline') return
    if (sceneNode.userData?.environmentEffect) return
    box.expandByObject(sceneNode)
  })
  return box
}

/** 依赖袋：`three` / `mountOptions` 都是挂载期不变量，直接持有引用即可。 */
export interface StageWeatherGroundProjectionDeps {
  three: any
  mountOptions: any
}

/** 地板包围盒按 `sceneRevision` 缓存（切户型才重算），缓存实例生命周期与编辑器一致。 */
export function createWeatherGroundBoundsResolver({ three, mountOptions }: StageWeatherGroundProjectionDeps) {
  let boundsCache: {
    revision: unknown
    root: unknown
    bounds: WeatherGroundBounds | null
  } | null = null
  return function weatherGroundBounds(): WeatherGroundBounds | null {
    const sceneRoot = mountOptions.modelRoot,
      cache = boundsCache
    if (cache && cache.revision === mountOptions.sceneRevision && cache.root === sceneRoot) return cache.bounds
    let bounds: WeatherGroundBounds | null = null
    if (sceneRoot) {
      const box = collectWeatherGroundBox(three, sceneRoot)
      if (!box.isEmpty())
        bounds = {
          minX: box.min.x,
          maxX: box.max.x,
          minZ: box.min.z,
          maxZ: box.max.z,
          y: box.min.y,
        }
    }
    boundsCache = { revision: mountOptions.sceneRevision, root: sceneRoot, bounds }
    return bounds
  }
}
