/**
 * 渲染 / 状态分发热点计数（常驻、极廉价）。
 *
 * 这些计数器存在的唯一目的是**让性能回退可被断言**：增量成本必须是「一次自增」，
 * 不允许在热路径里做 JSON 序列化、遍历或字符串拼接。诊断页与 `perf-baseline`
 * 快照把它当普通数字读出来即可。
 *
 * 为什么不能只依赖 `?render-stats-test`：那个开关在生产默认关闭，于是 draw call /
 * marker 写次数这类最该防回退的指标完全没有基线可比 —— 回归时没人看得见。
 */

export interface RenderCounters {
  /** 累计 marker 元素重写次数（每个被写到的 marker 计 1，与帧数无关）。 */
  markerWrites: number
  /** 累计跨 iframe 下发的实体状态条数（不是字节数；条数已足够发现「全表克隆」）。 */
  stateEntitiesSent: number
  /** 累计跨 iframe 整表下发次数（`patch !== true` 的帧数）。 */
  stateFullTableSends: number
  /** 最近一次采集到的 draw call 数（不可累加，只保留当前值）。 */
  drawCalls: number
  /** 最近一次采集到的 GPU 几何 / 纹理对象数。 */
  geometries: number
  textures: number
}

const counters: RenderCounters = {
  markerWrites: 0,
  stateEntitiesSent: 0,
  stateFullTableSends: 0,
  drawCalls: 0,
  geometries: 0,
  textures: 0,
}

/** 记录一个 marker 的写块执行。 */
export function countMarkerWrite(amount = 1) {
  counters.markerWrites += amount
}

/**
 * 记录一次跨 iframe 状态下发。
 * @param entityCount 本次下发的实体条数。
 * @param isFullTable 是否为「未带 patch 标志」的整表下发。
 */
export function countStateSend(entityCount: number, isFullTable: boolean) {
  counters.stateEntitiesSent += entityCount
  isFullTable && (counters.stateFullTableSends += 1)
}

/** 记录一次渲染器统计采集（来自 `renderer.info`）。 */
export function countRendererStats(drawCalls: number, geometries: number, textures: number) {
  counters.drawCalls = drawCalls
  counters.geometries = geometries
  counters.textures = textures
}

/** 读取当前计数快照（拷贝，调用方可安全持有）。 */
export function getRenderCounters(): RenderCounters {
  return { ...counters }
}

/** 清零累计类计数（瞬时类字段保留最后一个采样值）。 */
export function resetRenderCounters() {
  counters.markerWrites = 0
  counters.stateEntitiesSent = 0
  counters.stateFullTableSends = 0
}
