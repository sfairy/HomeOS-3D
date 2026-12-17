/** 网格原语的「尺寸 + 位置」元组形薄包装：`box` / `cyl`。参数表达式的求值顺序是`parent → [w,h,d] → [x,y,z] → color → options`，数组字面量的元素按书写顺序求值，因此与`parent, w, h, d, x, y, z, color, options` 完全一致（无副作用重排）。 */

import type { BoxMeshOptions, CylinderMeshOptions } from '../app-types'
import { addCylinderMesh } from '../scene-geometry'
import { addBoxMesh } from './batching'

/** 三维尺寸 / 坐标：`[宽, 高, 深]`、`[x, y, z]`；圆柱为 `[上半径, 下半径, 高]`。 */
type MeshTriple = readonly [number, number, number]

/** 盒体：`box(父节点, [宽, 高, 深], [x, y, z], 颜色, 选项?)`。 */
export function box(parent: unknown, size: MeshTriple, at: MeshTriple, color: unknown, options?: BoxMeshOptions) {
  return addBoxMesh(parent, size[0], size[1], size[2], at[0], at[1], at[2], color, options)
}

/** 圆柱：`cyl(父节点, [上半径, 下半径, 高], [x, y, z], 颜色, 选项?)`。 */
export function cyl(parent: unknown, size: MeshTriple, at: MeshTriple, color: unknown, options?: CylinderMeshOptions) {
  return addCylinderMesh(parent, size[0], size[1], size[2], at[0], at[1], at[2], color, options)
}
