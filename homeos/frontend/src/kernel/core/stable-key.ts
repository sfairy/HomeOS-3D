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

const ids = new WeakMap<object, number>()
let nextId = 0

/**
 * 取稳定 key。
 * @param value 任意列表项；对象走 WeakMap，原始值直接用作 key
 * @returns 可用于 `:key` 的值
 */
export function stableKey(value: unknown): number | string {
  if (value !== null && typeof value === 'object') {
    const object = value as object
    let id = ids.get(object)
    if (id === undefined) {
      id = ++nextId
      ids.set(object, id)
    }
    return id
  }
  return typeof value === 'number' ? value : String(value)
}
