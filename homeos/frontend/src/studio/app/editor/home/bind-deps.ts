/** 把 M 里每个「deps 首参实现」映射成「去掉 deps 的同形函数」。 */
type BoundDeps<M> = {
  [K in keyof M]: M[K] extends (deps: never, ...args: infer A) => infer R ? (...args: A) => R : never
}

/** 运行期只关心「能接收 deps + 任意实参」，具体形状由 `BoundDeps` 在类型层给出。 */
type LooseImpl<D> = (deps: D, ...args: never[]) => unknown

/**
 * 生成一个「deps 域绑定器」。
 *
 * @param getDeps 每次调用时取当前 deps 快照的工厂（保持旧包装的「延迟读取」语义）
 * @returns 接受实现表、返回同形绑定函数的函数
 */
export function bindDeps<D>(getDeps: () => D) {
  return <M extends Record<string, (deps: D, ...args: never[]) => unknown>>(impls: M): BoundDeps<M> => {
    const bound: Record<string, (...args: never[]) => unknown> = {}
    for (const key of Object.keys(impls) as (keyof M & string)[]) {
      const impl = impls[key] as unknown as LooseImpl<D>
      bound[key] = (...args: never[]) => impl(getDeps(), ...args)
    }
    return bound as unknown as BoundDeps<M>
  }
}
