/**
 * 楼板几何的统一构建与去重（上游 `studio-floor-slab.js` 的本仓库口径）。
 *
 * ## 解决什么
 *
 * 多楼层「全楼」预览会把每一层完整重建一遍，而**楼板是整层最大的一块几何**：
 * 每层都要走一次 `ExtrudeGeometry(墙轮廓并集 - 洞口, depth)`。相同户型（复制楼层、
 * 上下层轮廓一致）的这块几何完全一样，重复构建纯粹白烧 CPU 与显存。
 *
 * ## 做法
 *
 * 按「轮廓规范键 + 挤出深度」缓存 —— 复用本仓库已有的持久几何缓存
 * （`geometryCacheHandle.geometry`，舞台侧才有；编辑器侧为 `null` 时直接构建）。
 * 缓存的 `geometry()` 每次返回**一份新的几何实例**，所以多层共享缓存不会在
 * 「释放某一层的节点」时把别层的几何一起 dispose。
 *
 * ## 边界
 *
 * 传入的是**已经构建好的 `THREE.Shape` 列表**而不是轮廓点：调用方本来就要区分
 * 「有洞口 / 无洞口」「单环 / 多环」三种形状来源，这里再实现一遍形状构建只会让
 * 绕序与孔洞归属出现第二套口径。本模块只负责「同一形状要不要重建」。
 */

import { canonicalPolygonKey } from './geometry'
import { floorSlabWithoutTop } from './floor-finish'

/** 世界坐标环（与场景里的平面环同构：只读 `x` / `y`）。 */
type SlabLoop = Array<{ x: number; y: number }>

/** 几何缓存的**结构类型**：只声明用到的那一个方法，避免与 `cache.ts` 形成类型环。 */
interface SlabGeometryCache {
  geometry: (three: any, primaryKey: string, secondaryKey: unknown, produce: () => unknown) => unknown
}

/** 环 → 规范键（浮点按 1e-4 对齐：同一户型两次构建的坐标会有末位误差）。 */
function slabLoopKey(loops: readonly SlabLoop[]): string {
  return loops.map((loop) => canonicalPolygonKey(loop, 4)).join('|')
}

/**
 * 构建（或从缓存取）楼板挤出几何。
 *
 * @param shapes 已经构建好的 `THREE.Shape` 列表（含孔洞）。
 * @param loops  与 `shapes` 对应的**原始轮廓**，仅用于算缓存键。
 * @param cache  持久几何缓存；`null` 时直接构建（编辑器侧就是这种情形）。
 */
export function floorSlabGeometry(
  three: any,
  shapes: readonly any[],
  loops: readonly SlabLoop[],
  depth: number,
  cache: SlabGeometryCache | null | undefined,
  { stepCount = 1, stripTop = false }: { stepCount?: number; stripTop?: boolean } = {},
): any {
  const build = () => {
    const geometry = new three.ExtrudeGeometry(shapes as any[], {
      depth,
      bevelEnabled: false,
      steps: stepCount,
    })
    return stripTop ? floorSlabWithoutTop(three, geometry) : geometry
  }
  if (!cache || !shapes.length) return build()
  const key = `${slabLoopKey(loops)}#${Math.round(depth * 1e4)}#${stepCount}#${shapes.length}#${stripTop ? 'body' : 'full'}`
  try {
    return cache.geometry(three, 'floor-slab', key, build)
  } catch {
    // 缓存自身出错（配额、序列化失败）时降级为直接构建：楼板必须画出来。
    return build()
  }
}

/**
 * 一次楼层构建的上下文（上游 `createFloorBuildContext`）。
 *
 * 楼板是每层最大的一块几何；「全楼」模式会连续构建多层。上下文把「当前在构建哪一层、
 * 构建原点、代数、是否仍然有效」收在一处，避免闭包里散落同名变量。
 *
 * `generation` 用 `Symbol` 做「同一层被重建了几次」的标记：异步回调（材质、烘焙）
 * 落地前必须用 `isCurrent()` 复核，否则会把上一代的结果贴到新楼层上。
 */
interface FloorBuildContext {
  floorRoot: any
  floorId: string
  sceneData: any
  buildOrigin: Readonly<{ x: number; y: number }>
  generation: symbol
  isCurrent: () => boolean
}

export function createFloorBuildContext(
  floorRoot: any,
  floor: { id?: unknown; scene?: unknown },
  {
    origin = { x: 0, y: 0 },
    generation = Symbol('floor build'),
    isCurrent = () => true,
  }: { origin?: { x: number; y: number }; generation?: symbol; isCurrent?: () => boolean } = {},
): FloorBuildContext {
  return Object.freeze({
    floorRoot,
    floorId: String(floor?.id ?? ''),
    sceneData: floor?.scene ?? null,
    buildOrigin: Object.freeze({ x: Number(origin.x) || 0, y: Number(origin.y) || 0 }),
    generation,
    isCurrent,
  })
}

/**
 * 楼板装配器（上游 `createFloorSlabAssembler` 的本仓库口径）。
 *
 * 与上游的差别：上游把「主楼板 + 分区盖板 + 材质 + userData」全部塞进装配器；本仓库的
 * 铺装/盖板与材质各有独立链路（`scene-assembly`），这里只统一**主楼板几何**的构建与
 * 代数校验，避免两套「要不要重建」的判据。
 *
 * @param buildSlab 实际产出几何的函数（通常就是 `floorSlabGeometry`）
 * @returns 构建函数；`isCurrent()` 为 false 时返回 `null`（调用方应丢弃这次结果）
 */
export function createFloorSlabAssembler(
  context: FloorBuildContext,
  buildSlab: (shapes: readonly any[], loops: readonly SlabLoop[], depth: number) => any,
): (shapes: readonly any[], loops: readonly SlabLoop[], depth: number) => any | null {
  return (shapes, loops, depth) => (context.isCurrent() ? buildSlab(shapes, loops, depth) : null)
}
