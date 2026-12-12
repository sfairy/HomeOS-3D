/**
 * 给「没有 id 的对象行」生成稳定的列表 key。
 *
 * 为什么需要它：`v-for` 用下标当 key 时，中段删除会让后续行的 DOM 实例被复用给**另一条数据**
 * —— 输入框里的值、展开状态、焦点、子组件内部状态都会跟着错位（真实场景：删掉第 1 个摄像头，
 * 第 2 个的实体选择器把它的搜索词和下拉状态带到了新行上）。
 *
 * 这些列表的数据模型里只有业务字段（`entityId` / `phrases` …），没有主键；而业务字段在编辑
 * 过程中本来就会变，所以不能拿它当 key。对象的**身份**才是稳定的：新增一行是新对象，
 * 删除一行其他对象不变，编辑只是改字段。`WeakMap` 正好把「对象 → 序号」记下来，
 * 且不会阻止行对象被回收。
 *
 * @returns 由行对象取稳定 key 的函数（同一对象恒返回同一个数字）
 */
export function createRowKey() {
  const ids = new WeakMap<object, number>()
  let next = 0
  return (row: object): number => {
    let id = ids.get(row)
    if (id === undefined) {
      next += 1
      id = next
      ids.set(row, id)
    }
    return id
  }
}
