/**
 * 接触阴影的「台面层选择」（`studio-contact-surface-layout.js`，0.9.1 新增）。
 *
 * ## 解决的问题
 *
 * 0.9.0 的选层是「按三角面面积排序后取前 N 层」。桌面摆件（花瓶、相框、餐具）
 * 的台面面积极小、位置却在最上面，一旦超出层数预算就被整体丢掉 ——
 * 表现是「桌上的小物件没有接触阴影，看着像浮着」。
 *
 * 0.9.1 的改法是**保底 + 权重**：先保底保留最高的几层（摆件），余下名额再按面积补
 * （地面家具的阴影更重要），最后按高度升序返回，查找表可以线性铺。
 *
 * ## 为什么这里只有「选层」
 *
 * 上游同一模块还导出了查找表规划（`planSurfaceTiles` / `buildSurfaceLookup`）与
 * 受光面参数。本项目的查找表构建在 `studio-plan2-contact-shadows.ts`（按 `ceil`
 * 分块打包 + 持久快照），已工作且与快照格式绑定 —— 再实现一套只会出现两个真源。
 * 所以这里只保留「本仓库确实需要、且上游新增」的那一件事。
 */

/** 查找表允许的最大层数。超过这个数，UV 采样会在相邻层之间抖动。 */
export const SURFACE_MAX_LEVELS = 16

/** 一个台面层：`height` 是相对地面的平均高度，`area` 是三角面权重（可缺省）。 */
export type SurfacePlane = { height: number; area?: number }

/**
 * 按「保底 + 权重」挑选要保留的层。
 *
 * - 先取**最高的** `floor(limit / 4)` 层（桌面摆件优先，它们总在最上面）；
 * - 余下名额按面积从大到小补（地面家具的阴影更重要）；
 * - 结果按高度升序返回，供查找表直接线性铺。
 *
 * 泛型是为了保留调用方自己的字段（例如接触阴影层的 `top`）：
 * 这里只读写 `height` / `area`，不该把上层对象拍平成 `SurfacePlane`。
 */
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
