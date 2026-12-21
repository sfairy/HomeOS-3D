/**
 * `countJsonLeafDiff` 对拍自检（bun 直接执行 TS）。
 *
 * 以旧实现（容器节点回落 `JSON.stringify(a) === JSON.stringify(b)`）为 oracle，
 * 随机生成含 NaN / ±Infinity / undefined / null / 空对象 / 长度差数组的 JSON 树，
 * 断言新实现（容器结构化等价）计数逐项一致，并做一次大对象耗时冒烟。
 */
import { countJsonLeafDiff, countObjectFieldDiff } from '../../../../homeos/frontend/src/core/base/count-json-leaf-diff'

const failures: string[] = []
function check(name: string, condition: boolean, detail = '') {
  if (!condition) failures.push(`${name}${detail ? `：${detail}` : ''}`)
}

// ── 旧实现 oracle（保持与改造前逐字等价的语义） ──
function oldValueKind(value: unknown) {
  if (value === null) return 'null'
  if (Array.isArray(value)) return 'array'
  return typeof value
}
function oldIsPlainObject(value: unknown): value is Record<string, unknown> {
  return oldValueKind(value) === 'object'
}
function oldLeafEqual(a: unknown, b: unknown) {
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
  return JSON.stringify(a) === JSON.stringify(b)
}
function oldWalk(a: unknown, b: unknown): number {
  if (oldLeafEqual(a, b)) return 0
  const aMissing = a === undefined
  const bMissing = b === undefined
  if (aMissing && bMissing) return 0
  if (aMissing || bMissing) {
    const sole = aMissing ? b : a
    if (sole === null || sole === '') return sole === (aMissing ? a : b) ? 0 : 1
    const kind = oldValueKind(sole)
    if (kind === 'array') {
      return (sole as unknown[]).reduce(
        (n: number, item) => n + oldWalk(aMissing ? undefined : item, bMissing ? undefined : item),
        0,
      )
    }
    if (oldIsPlainObject(sole)) {
      return Object.keys(sole).reduce(
        (n: number, key) => n + oldWalk(aMissing ? undefined : sole[key], bMissing ? undefined : sole[key]),
        0,
      )
    }
    return 1
  }
  const kindA = oldValueKind(a)
  const kindB = oldValueKind(b)
  if (kindA !== kindB) return 1
  if (kindA === 'array') {
    const arrA = a as unknown[]
    const arrB = b as unknown[]
    let count = 0
    for (let i = 0; i < Math.max(arrA.length, arrB.length); i++) count += oldWalk(arrA[i], arrB[i])
    return count
  }
  if (oldIsPlainObject(a) && oldIsPlainObject(b)) {
    let count = 0
    for (const key of Object.keys(a)) count += oldWalk(a[key], b[key])
    for (const key of Object.keys(b)) if (!(key in a)) count += oldWalk(undefined, b[key])
    return count
  }
  return 1
}
function oracle(left: unknown, right: unknown) {
  const a = typeof left === 'string' ? JSON.parse(left) : left
  const b = typeof right === 'string' ? JSON.parse(right) : right
  return oldWalk(a, b)
}

// ── 确定性随机生成器 ──
let seed = 0x5eed1234
function rand() {
  seed ^= seed << 13
  seed ^= seed >>> 17
  seed ^= seed << 5
  return (seed >>> 0) / 0xffffffff
}
function pick<T>(items: T[]): T {
  return items[Math.floor(rand() * items.length) % items.length]
}
const scalarPool: unknown[] = [
  null,
  undefined,
  '',
  'x',
  '客厅',
  0,
  1,
  -1,
  3.14,
  -0,
  NaN,
  Infinity,
  -Infinity,
  true,
  false,
]
function gen(depth: number): unknown {
  if (depth <= 0 || rand() < 0.45) return pick(scalarPool)
  if (rand() < 0.45) {
    const len = Math.floor(rand() * 4)
    const arr: unknown[] = []
    for (let i = 0; i < len; i++) arr.push(gen(depth - 1))
    return arr
  }
  const obj: Record<string, unknown> = {}
  const keys = ['a', 'b', 'c', 'd', 'a b']
  const count = Math.floor(rand() * 4)
  const start = Math.floor(rand() * keys.length)
  for (let i = 0; i < count; i++) obj[keys[(start + i) % keys.length]] = gen(depth - 1)
  return obj
}
function clone(value: unknown): unknown {
  if (value === null || typeof value !== 'object') return value
  if (Array.isArray(value)) return value.map(clone)
  const out: Record<string, unknown> = {}
  for (const key of Object.keys(value as Record<string, unknown>))
    out[key] = clone((value as Record<string, unknown>)[key])
  return out
}

// ── 1. 手工边界（NaN / 无限 / undefined / 空容器 / 键序 / 数组长度） ──
const edgePairs: Array<[unknown, unknown]> = [
  [{}, {}],
  [[], []],
  [[], {}],
  [null, undefined],
  [null, NaN],
  [NaN, Infinity],
  [{ a: NaN }, { a: null }],
  [{ a: [1, undefined] }, { a: [1, null] }],
  [{ a: { b: 1, c: 2 } }, { a: { c: 2, b: 1 } }],
  [{ a: 1 }, { a: 1, b: 2 }],
  [{ a: 1, b: 2 }, { a: 1 }],
  [
    [1, 2],
    [1, 2, 3],
  ],
  [
    [1, 2, 3],
    [1, 2],
  ],
  [{ a: undefined, b: 1 }, { b: 1 }],
  [JSON.stringify({ x: [1, 2, 3] }), { x: [1, 2, 4] }],
]
edgePairs.forEach(([a, b], index) => {
  const expected = oracle(a, b)
  const actual = countJsonLeafDiff(a, b)
  check(`边界 #${index} 计数一致`, actual === expected, `expected=${expected} actual=${actual}`)
})

// ── 2. 随机对拍：同树克隆微改与完全独立树 ──
let mismatches = 0
for (let i = 0; i < 1200; i++) {
  const base = gen(4)
  const other = clone(base)
  if (rand() < 0.5 && typeof other === 'object' && other !== null) {
    if (Array.isArray(other)) {
      if (rand() < 0.5) other.push(gen(1))
      else if (other.length) other[0] = gen(1)
    } else {
      const record = other as Record<string, unknown>
      record[Math.floor(rand() * 3) === 0 ? 'z' : 'a'] = gen(1)
    }
  }
  const right = rand() < 0.5 ? other : gen(4)
  // 顶层包一层对象：随机树根节点可能是普通字符串，而顶层字符串入参会被当作 JSON 解析。
  const wrappedLeft = { v: base }
  const wrappedRight = { v: right }
  const expected = oracle(wrappedLeft, wrappedRight)
  const actual = countJsonLeafDiff(wrappedLeft, wrappedRight)
  if (actual !== expected) {
    mismatches += 1
    if (mismatches <= 3) {
      check(
        `随机 #${i} 计数一致`,
        false,
        `expected=${expected} actual=${actual} left=${JSON.stringify(base)} right=${JSON.stringify(right)}`,
      )
    }
  }
}
check('1200 组随机树计数全部一致', mismatches === 0, `mismatches=${mismatches}`)

// ── 3. 字段级 diff 与旧 leafEqual 语义一致 ──
const baseline = { a: NaN, b: { k: [1, 2] }, c: 'same', d: undefined }
const current = { a: null, b: { k: [1, 2] }, c: 'same', d: undefined }
const fieldKeys = ['a', 'b', 'c', 'd', 'missing']
const inlineOracle = fieldKeys.filter(
  (key) => !oldLeafEqual(baseline[key as keyof typeof baseline], current[key as keyof typeof current]),
).length
check('countObjectFieldDiff 与旧语义一致', countObjectFieldDiff(baseline, current, fieldKeys) === inlineOracle)

// ── 4. 大对象耗时冒烟（不设硬阈值，只记录耗时） ──
const big: Record<string, unknown> = {}
for (let i = 0; i < 1200; i++) {
  big[`panel-${i}`] = { id: `p${i}`, x: i, y: i * 2, title: '客厅背景墙'.repeat(4), nested: { a: 1, b: [1, 2, 3] } }
}
const bigNext = clone(big) as Record<string, unknown>
;(bigNext['panel-600'] as Record<string, unknown>).title = 'changed'
const started = performance.now()
const bigDiff = countJsonLeafDiff(big, bigNext)
const elapsed = performance.now() - started
check('大对象 diff 结果正确', bigDiff === 1, String(bigDiff))
console.log(
  `countJsonLeafDiff 自检：大对象 ${JSON.stringify(big).length} 字节，diff=${bigDiff}，耗时 ${elapsed.toFixed(1)}ms`,
)

if (failures.length) {
  console.error(`countJsonLeafDiff 自检失败 ${failures.length} 项：`)
  for (const item of failures) console.error(`  ✗ ${item}`)
  process.exit(1)
}
console.log('countJsonLeafDiff 自检通过：边界 + 1200 组随机对拍与旧实现逐项一致。')
