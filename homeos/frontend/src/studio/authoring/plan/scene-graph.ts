/** three.js 场景图的**祖先链查询**：沿 `parent` 向上找 `userData` 字段、判可见性。现在口径统一为 **`visible === false` 才算不可见**（three.js 的语义：`visible` 默认 `true`，只有显式置 `false` 才不渲染；自定义节点可能根本没写这个字段）。 */

/** 能沿 `parent` 上溯的最小形状（three 的 `Object3D` 与自建节点都满足）。 */
interface AncestorNode {
  parent?: AncestorNode | null
  visible?: boolean
  userData?: Record<string, unknown> | null
}

/** 沿祖先链找第一个**定义了** `fieldName` 的 `userData` 值。用 `!== undefined` 而不是真值判断：`regionFloorId: ''` 是一个有意义的「显式空」，真值判断会跳过它继续向上，于是读到上一层的楼层 id。 */
export function findAncestorField(startObject: AncestorNode | null | undefined, fieldName: string): unknown {
  for (let ancestor: AncestorNode | null | undefined = startObject; ancestor; ancestor = ancestor.parent) {
    const value = ancestor.userData?.[fieldName]
    if (value !== undefined) return value
  }
  return undefined
}

/** 节点自身及其全部祖先是否可见。返回 `false` 的两种情形：链上任意节点的 `visible === false`，或给了 `rootNode` 但整条链都没碰到它（说明这个节点根本不在该子树里 —— 不能当成可见）。 */
export function isVisibleWithin(startNode: AncestorNode | null | undefined, rootNode?: AncestorNode | null): boolean {
  for (let current: AncestorNode | null | undefined = startNode; current; current = current.parent) {
    if (current.visible === false) return false
    if (rootNode && current === rootNode) return true
  }
  return !rootNode
}
