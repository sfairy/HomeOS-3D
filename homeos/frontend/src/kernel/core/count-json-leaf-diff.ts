/**
 * 统计两个 JSON 可序列化值之间变更的叶子节点数量的工具。
 * 用途：在实体状态 / 配置 diff 场景，量化「变化幅度」而非简单相等判断，
 * 用于决定是否触发重渲染、缓存失效或事件上报。
 */
/** 判定值类型标签（区分 null / array / 普通 object / 标量） */
function valueKind(value: unknown) {
  if (value === null) return 'null'
  if (Array.isArray(value)) return 'array'
  return typeof value
}

/** 是否为普通对象（非 null、非数组） */
function isPlainObject(value: unknown): value is Record<string, unknown> {
  return valueKind(value) === 'object'
}

/** JSON.stringify 会忽略的对象属性值（undefined / 函数 / symbol）。 */
function isJsonOmitted(value: unknown): boolean {
  return value === undefined || typeof value === 'function' || typeof value === 'symbol'
}

/** 数组槽位里被 JSON 序列化成 `null` 的值（undefined / 函数 / symbol）。 */
function jsonArraySlot(value: unknown): unknown {
  return isJsonOmitted(value) ? null : value
}

/** JSON 对象自有键（过滤掉 `JSON.stringify` 会忽略的属性，保持原键序）。 */
function jsonObjectKeys(value: Record<string, unknown>): string[] {
  return Object.keys(value).filter((key) => !isJsonOmitted(value[key]))
}

/**
 * 无分配结构化等价：与 `JSON.stringify(a) === JSON.stringify(b)` 逐字等价，
 * 但不再为每个容器节点生成整棵子树的字符串（避免大对象 diff 的 O(n²) 序列化开销）。
 * 键序差异按 JSON 序列化语义视为不同。
 */
function jsonContainerEqual(a: object, b: object): boolean {
  const aArray = Array.isArray(a),
    bArray = Array.isArray(b)
  if (aArray !== bArray) return false
  if (aArray) {
    const arrA = a as unknown[],
      arrB = b as unknown[]
    if (arrA.length !== arrB.length) return false
    for (let i = 0; i < arrA.length; i++) {
      if (!leafEqual(jsonArraySlot(arrA[i]), jsonArraySlot(arrB[i]))) return false
    }
    return true
  }
  const objA = a as Record<string, unknown>,
    objB = b as Record<string, unknown>,
    keysA = jsonObjectKeys(objA),
    keysB = jsonObjectKeys(objB)
  if (keysA.length !== keysB.length) return false
  for (let i = 0; i < keysA.length; i++) {
    if (keysA[i] !== keysB[i]) return false
    if (!leafEqual(objA[keysA[i]], objB[keysA[i]])) return false
  }
  return true
}

/**
 * 叶子节点相等性比较。
 *
 * 过去无条件 `JSON.stringify(a) === JSON.stringify(b)`：`walk()` 在**每个节点**上都会调用它，
 * 于是 100–500KB 的布局配置每改一个字符就要对整棵树做一次完整序列化（30–300ms）。
 * 这里标量走「不生成字符串」的快路，容器走结构化递归，判定语义与 JSON 序列化**逐字等价**：
 * - `NaN` / `±Infinity` 序列化成 `null`，所以它们之间、以及它们与 `null` 都相等；
 * - `null` 的 `typeof` 是 `'object'`，因此与 `undefined` 不等（`JSON.stringify(undefined)` 是 `undefined`）；
 * - 对象里值为 `undefined` / 函数 / symbol 的键被忽略，数组对应槽位序列化成 `null`。
 */
function leafEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true
  const kindA = typeof a,
    kindB = typeof b
  if ((kindA !== 'object' || a === null) && (kindB !== 'object' || b === null)) {
    if (kindA === 'number' || kindB === 'number') {
      const normA = typeof a === 'number' && !Number.isFinite(a) ? null : a,
        normB = typeof b === 'number' && !Number.isFinite(b) ? null : b
      return normA === normB
    }
    return false
  }
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') return false
  return jsonContainerEqual(a, b)
}

/**
 * 递归统计两个 JSON 可序列化值之间变更的叶子节点数量。
 * 对象按字段、数组按元素递归；标量/ null 不等时计 1。
 * @param left 基线值（可为 JSON 字符串，会自动 parse）
 * @param right 当前值（可为 JSON 字符串，会自动 parse）
 * @returns 变更叶子节点数
 */
export function countJsonLeafDiff(left: unknown, right: unknown) {
  const a = typeof left === 'string' ? JSON.parse(left) : left
  const b = typeof right === 'string' ? JSON.parse(right) : right
  return walk(a, b)
}

/** 递归核心：返回 a/b 之间的变更叶子数 */
function walk(a: unknown, b: unknown): number {
  if (leafEqual(a, b)) return 0

  const aMissing = a === undefined
  const bMissing = b === undefined
  if (aMissing && bMissing) return 0

  // 一侧缺失时，对存在的一侧递归统计其叶子数（空值视为 0 变更）
  if (aMissing || bMissing) {
    const sole = aMissing ? b : a
    if (sole === null || sole === '') return sole === (aMissing ? a : b) ? 0 : 1
    const kind = valueKind(sole)
    if (kind === 'array') {
      return (sole as unknown[]).reduce(
        (n: number, item) => n + walk(aMissing ? undefined : item, bMissing ? undefined : item),
        0,
      )
    }
    if (isPlainObject(sole)) {
      return Object.keys(sole).reduce(
        (n: number, key) => n + walk(aMissing ? undefined : sole[key], bMissing ? undefined : sole[key]),
        0,
      )
    }
    return 1
  }

  const kindA = valueKind(a)
  const kindB = valueKind(b)
  // 类型不同直接计 1（无法递归对齐）
  if (kindA !== kindB) return 1

  if (kindA === 'array') {
    const arrA = a as unknown[]
    const arrB = b as unknown[]
    const maxLen = Math.max(arrA.length, arrB.length)
    let count = 0
    for (let i = 0; i < maxLen; i++) {
      count += walk(arrA[i], arrB[i])
    }
    return count
  }

  if (isPlainObject(a) && isPlainObject(b)) {
    // 不做 `new Set([...Object.keys(a), ...Object.keys(b)])`：那是每个对象节点两次数组展开
    // 加一个 Set。先走 a 的键，再补 b 独有的键，结果完全一致。
    let count = 0
    for (const key of Object.keys(a)) count += walk(a[key], b[key])
    for (const key of Object.keys(b)) if (!(key in a)) count += walk(undefined, b[key])
    return count
  }

  return 1
}

/**
 * 按指定顶层字段统计变更数（字段级，不递归展开）。
 * @param baseline 基线对象
 * @param current 当前对象
 * @param keys 需要比较的字段名列表
 * @returns 发生变更的字段数
 */
export function countObjectFieldDiff(
  baseline: Record<string, unknown> | null | undefined,
  current: Record<string, unknown> | null | undefined,
  keys: string[],
) {
  let count = 0
  for (const key of keys) {
    if (!leafEqual(baseline?.[key], current?.[key])) count++
  }
  return count
}
