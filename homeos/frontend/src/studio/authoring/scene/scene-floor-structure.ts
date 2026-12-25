import { StudioAppContext } from '../app/app-context'
import { closedWallFloorPolygons, closedWallRoomPolygons } from '../plan/geometry'
import { isPlacedItemHidden } from '../items/placement/placed-item-state'
import { floorRegionVoids } from '../plan/floor-finish'
import { sceneFloorFinishLayers, trialLayout } from '../plan/levels-trial'
import type { TrialLayout } from '../plan/levels-trial'

export type SceneFloorCap = {
  kind?: string
  regionId?: string
  loops: Array<Array<{ x: number; y: number }>>
  offset?: number
}

type SceneFloorStructure = {
  caps: SceneFloorCap[]
  levels: TrialLayout | null
  base: number
  voids: { openings: Array<Array<{ x: number; y: number }>>; courtyards: Array<Array<{ x: number; y: number }>> }
}

/**
 * 场景级地面结构（对齐上游 `FD` 的 `Zc` + `floorFinishLayers` + `Bw`）：
 * 先按墙体楼板轮廓、房间、洞口、庭院裁切分区铺面，再仅在存在高差分区时推导高差布局。
 * caps 已换算到世界米制；layout 使用裁切后的 cap，而非未经裁切的原始分区轮廓。
 */
export function sceneFloorStructureForRuntime(
  appCtx: StudioAppContext,
  ppm: number,
  toWorld: (point: { x: number; y: number }) => { x: number; z: number },
  floorRegions: any,
  wallPolygons?: any[],
): SceneFloorStructure {
  const regions: any[] = Array.isArray(floorRegions) ? floorRegions : [],
    wallFootprints = wallPolygons ?? closedWallFloorPolygonsForScene(appCtx, ppm),
    visibleItems = (appCtx.studioState?.items || []).filter(
      (item: any) => item && !isPlacedItemHidden(appCtx, item.id),
    ),
    finish = sceneFloorFinishLayers({
      floorPolygons: wallFootprints,
      walls: appCtx.studioState?.walls || [],
      items: visibleItems,
      floorRegions: regions,
      ppm,
      toWorld: (point) => {
        const world = toWorld(point)
        return { x: world.x, y: world.z }
      },
    }),
    hasLevels = regions.some((region: any) => region?.levelCm)
  let levels: TrialLayout | null = null
  if (finish.caps.length && hasLevels) {
    try {
      levels = trialLayout(finish.caps, regions)
    } catch {
      levels = null
    }
  }
  const caps: SceneFloorCap[] = levels
    ? levels.caps.map((cap) => ({
        kind: cap.kind || cap.finish || 'theme',
        regionId: cap.regionId,
        loops: cap.loops,
        offset: cap.offset,
      }))
    : finish.caps.map((cap) => ({
        kind: cap.kind,
        regionId: cap.regionId,
        loops: cap.loops,
        offset: 0,
      }))
  return {
    caps,
    levels,
    base: levels?.base || 0,
    voids: { openings: finish.openings, courtyards: finish.courtyards },
  }
}

/** 场景楼板轮廓（与 `cachedWallPolygons` 同源：`closedWallFloorPolygons(walls, tolerance)`）。 */
function closedWallFloorPolygonsForScene(appCtx: StudioAppContext, ppm: number): any[] {
  return closedWallFloorPolygons(appCtx.studioState?.walls || [], Math.max(1, ppm * 0.01))
}

/** 写入住户户型地面元数据，供选择作用域判定（`getDefaultSelectionScope`）对比院落变更。 */
export function syncFloorFinishCourtyards(
  appCtx: StudioAppContext,
  ppm: number,
  wallPolygons: any[],
  floorRegions: any,
) {
  const sceneRoot = appCtx.sceneRootNode
  if (!sceneRoot) return
  sceneRoot.userData.floorFinishCourtyards = '[]'
  if (!(Array.isArray(floorRegions) && floorRegions.length && wallPolygons.length)) return
  const rooms = closedWallRoomPolygons(appCtx.studioState.walls, Math.max(1, ppm * 0.01)),
    visibleItems = appCtx.studioState.items.filter((item: any) => !isPlacedItemHidden(appCtx, item.id))
  sceneRoot.userData.floorFinishCourtyards = JSON.stringify(floorRegionVoids(visibleItems, rooms, ppm).courtyards)
}
