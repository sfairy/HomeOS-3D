/** 接触阴影的「台面层选择」（`studio-contact-surface-layout.js`，）。 */

/** 查找表允许的最大层数。超过这个数，UV 采样会在相邻层之间抖动。 */
export const SURFACE_MAX_LEVELS = 16

/** 一个台面层：`height` 是相对地面的平均高度，`area` 是三角面权重（可缺省）。 */
type SurfacePlane = { height: number; area?: number }

/** 按「保底 + 权重」挑选要保留的层。泛型是为了保留调用方自己的字段（例如接触阴影层的 `top`）：这里只读写 `height` / `area`，不该把上层对象拍平成 `SurfacePlane`。 */
export function selectSurfacePlanes<T extends SurfacePlane>(planes: readonly T[], limit = SURFACE_MAX_LEVELS): T[] {
  const capped = Math.max(1, Math.min(SURFACE_MAX_LEVELS, Math.floor(limit)))
  if (planes.length <= capped) return [...planes].sort((left, right) => left.height - right.height)
  const guaranteed = Math.max(1, Math.floor(capped / 4))
  const byHeight = [...planes].sort((left, right) => right.height - left.height)
  const kept = new Set<T>(byHeight.slice(0, guaranteed))
  const rest = planes.filter((plane) => !kept.has(plane)).sort((left, right) => (right.area ?? 0) - (left.area ?? 0))
  for (const plane of rest) {
    if (kept.size >= capped) break
    kept.add(plane)
  }
  return [...kept].sort((left, right) => left.height - right.height)
}
