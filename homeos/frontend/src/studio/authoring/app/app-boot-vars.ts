/**
 * 引导闭包 ↔ 拆出工厂（`app-boot-hosts` / `app-boot-runtime`）之间的可变槽袋。
 *
 * 原实现里 `implHosts` / `studioRuntime` 的 getter 直接闭包引用引导体内的局部变量；
 * 拆出后工厂函数看不到那些词法变量，改由本槽袋中转：`bindModuleVars` 在引导闭包内
 * 一次性把每个变量登记成 `get/set` 槽（getter 现取、setter 写回原变量），
 * 求值时机与「闭包内直接引用」完全一致。
 */
export interface BootModuleRefs {
  [key: string]: any
}

/** 把一批「读 = 现取、写 = 写回」的槽定义登记到槽袋上（描述符原样 defineProperty）。set 可省略（只读槽）。 */
export function bindModuleVars(
  refs: BootModuleRefs,
  slots: Record<string, { get(): any; set?(value: any): void }>,
): void {
  for (const [name, slot] of Object.entries(slots)) {
    Object.defineProperty(refs, name, { get: slot.get, set: slot.set, enumerable: true, configurable: true })
  }
}
