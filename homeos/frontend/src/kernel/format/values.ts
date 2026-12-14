/**
 * 值的**解析与收敛**：把「输入框里的原始值」「可能被序列化过的 JSON」收成有限数值或对象。
 *
 * ## 为什么单独成一个文件（原 `misc.ts` 的一半）
 *
 * 这六个函数只做纯值变换、不碰 DOM 也不发请求，是同一类东西；它们原先与
 * `downloadBlob`（触发浏览器下载）、`createFetchSequence`（请求竞态序号）挤在一个
 * 叫 `misc.ts` 的文件里 —— `misc` 读不出任何职责，而把有副作用的与纯函数混在一起，
 * 也让「这个文件能不能在 node 里跑」变成了要看运气。
 *
 * `clonePlain` / `stableKey` 原本各自一个文件（16 / 37 行），都只处理「对象」这一件事，
 * 一并收进来。
 */
import { toRaw } from 'vue'
import { clamp } from '@homeos/shared/math/clamp'

/**
 * 解析用户输入的数值。
 * 空串/空白返回 null，避免 `Number('') === 0` 被当成有效输入。
 * @param raw 输入框原始值
 * @returns 有限数字，或 null（空/非法）
 */
export function parseOptionalNumber(raw: unknown): number | null {
  if (raw == null) return null
  const s = String(raw).trim()
  if (s === '') return null
  const n = Number(s)
  return Number.isFinite(n) ? n : null
}

/**
 * 将任意值钳制到 [min, max] 区间。
 * @param value 输入值（会尝试 Number 转换）
 * @param min 最小值（非有限数时回退到此值）
 * @param max 最大值
 * @returns 钳制后的数值
 */
export function clampNum(value: unknown, min: number, max: number): number {
  const n = parseOptionalNumber(value)
  if (n == null) return min
  return clamp(n, min, max)
}

/**
 * 将任意值钳制到 0–100 的百分比，并保留两位小数。
 * @param value 输入值
 * @returns 百分比数值（0–100）
 */
export function clampPct(value: unknown): number {
  return Number(clampNum(value, 0, 100).toFixed(2))
}

/** 宽松 JSON 解析回退策略：'null' 返回 null；'raw' 返回原始字符串 */
type JsonLooseFallback = 'null' | 'raw'

/**
 * 宽松 JSON 解析：数组/对象原样返回；字符串尝试 JSON.parse。
 * @param value 输入值
 * @param fallback 解析失败时的回退策略，默认 'null'
 * @returns 解析结果；失败时按 fallback 返回 null 或原始值
 */
export function parseJsonLoose<T = unknown>(
  value: unknown,
  fallback: JsonLooseFallback = 'null',
): T | string | null | unknown {
  if (value == null || value === '') return fallback === 'null' ? null : value
  if (Array.isArray(value) || typeof value === 'object') return value
  if (typeof value !== 'string') return value
  try {
    return JSON.parse(value) as T
  } catch {
    return fallback === 'raw' ? value : null
  }
}

/**
 * 深拷贝可序列化纯数据。
 *
 * @param value 待拷贝数据（建议为纯数据 / Vue ref 内部值）
 * @returns 与原值无引用关联的深拷贝；`structuredClone` 失败时回退 JSON 拷贝
 */
export function clonePlain<T>(value: T): T {
  try {
    return structuredClone(toRaw(value)) as T
  } catch {
    // 含不可克隆成员（函数 / 代理 / DOM 引用）时退到 JSON 往返：会丢 undefined 与
    // 非 JSON 类型，但这些值本就不该出现在「拷贝一份去比较」的场景里。
    return JSON.parse(JSON.stringify(value)) as T
  }
}

/**
 * 稳定 key：给「没有天然主键、但需要列表 key」的对象分配一次性 id。
 *
 * 为什么需要它：`v-for` 用下标当 key 时，数组**中段**插入/删除会让后面所有
 * 元素的 key 整体错位，Vue 只能就地复用 DOM —— 表现为「输入框里的光标跳到
 * 上一行」「动画从错误的位置开始」。给对象本身挂一个不可变 id 就能让 key 跟随
 * 元素移动。
 *
 * 为什么用 WeakMap 而不是往对象上加 `__uid` 字段：
 * - 这些对象会被整体序列化回后端（触发/条件/账号行），多一个字段就是多一份
 *   需要清洗的脏数据；
 * - WeakMap 不阻止回收，对象被丢弃时条目自动消失，不需要手工清理。
 *
 * 对象在编辑过程中是**原地修改**的（`clause.condValue = x`），引用不变，
 * 所以 id 在重排、改值之后都保持稳定。
 */
const stableKeyIds = new WeakMap<object, number>()
let nextStableKeyId = 0

/**
 * 取稳定 key。
 * @param value 任意列表项；对象走 WeakMap，原始值直接用作 key
 * @returns 可用于 `:key` 的值
 */
export function stableKey(value: unknown): number | string {
  if (value !== null && typeof value === 'object') {
    const object = value as object
    let id = stableKeyIds.get(object)
    if (id === undefined) {
      nextStableKeyId += 1
      id = nextStableKeyId
      stableKeyIds.set(object, id)
    }
    return id
  }
  // 原始值本身就是稳定的 key；数字原样返回，其余转字符串（与 `:key` 的接受面一致）。
  return typeof value === 'number' ? value : String(value)
}
