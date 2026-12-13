/**
 * 楼层/模型绑定的索引：吊扇、晾衣机、扫地车、音箱四个 runtime 模块每次 sync 都要对每个模型
 * 按「floorId + modelId」找绑定，原先每处都是一次线性 find —— 模型数 × 绑定数就是 O(n²)。
 * 这里一次性把绑定摊成两层 Map（第一层楼层、第二层模型），查找回到 O(1)，建索引仍只是 O(n)。
 *
 * 索引**不缓存**：多数调用点的绑定数组是每次 sync 现拼的（collectSpeakerBindings 之类），
 * 按数组身份缓存必然 miss；按 revision 缓存又会把不同绑定集合串到一起。单次建表已经很便宜。
 */

/** 按「楼层 + 模型」取绑定；找不到时返回 undefined，与原先 Array.prototype.find 一致。 */
export type BindingLookup = (floorId: any, modelId: any) => any

export function buildBindingIndex(bindings: readonly any[] = []): BindingLookup {
  const bindingsByFloor = new Map<any, Map<any, any>>()
  for (const binding of bindings) {
    if (!binding) continue
    let floorBindings = bindingsByFloor.get(binding.floorId)
    if (!floorBindings) {
      floorBindings = new Map()
      bindingsByFloor.set(binding.floorId, floorBindings)
    }
    // 同一楼层+模型有重复绑定时保留第一条，与原先线性 find() 的命中结果一致。
    if (!floorBindings.has(binding.modelId)) floorBindings.set(binding.modelId, binding)
  }
  return (floorId: any, modelId: any) => bindingsByFloor.get(floorId)?.get(modelId)
}
