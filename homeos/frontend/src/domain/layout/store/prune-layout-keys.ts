/** 布局对象的「按基线裁剪顶层键」。抽成纯函数是为了能在 node 里断言这条语义：**目标必须与基线键集合一致**，不是「包含基线」。 */

/** 删除 `target` 中不存在于 `baseline` 的顶层键（就地修改，返回是否删过键）。 */
export function pruneMissingLayoutKeys(target: Record<string, unknown>, baseline: Record<string, unknown>): boolean {
  let removed = false
  for (const key of Object.keys(target)) {
    if (key in baseline) continue
    delete target[key]
    removed = true
  }
  return removed
}
