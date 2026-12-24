/**
 * 帧时间戳比较判据（纯函数，无依赖）。
 *
 * 从 `homeos/frontend/src/modules/entities/model/state.ts` 原样下沉：socket.io 侧与
 * `/ws/runtime` 侧比的是同一份「谁更新」判据，studio 渲染器只借用这一支，不该为此
 * 依赖整个实体 store 模块；下沉后 modules 侧原实现改为从本文件转发，两条通道共用同一实现。
 */

/**
 * 解析 HA 时间戳（``2026-11-01T00:00:00.123456+00:00``）为 epoch ms。
 *
 * 为什么不直接 ``Date.parse``：HA 的时间戳带**微秒**（6 位小数），而 ECMAScript 只规定
 * 到毫秒，Safari 等引擎会直接返回 ``Invalid Date``。先截到 3 位再交给 ``Date.parse``，
 * 各引擎行为才一致。
 */
function parseHaTimestamp(value: unknown): number | null {
  if (typeof value !== 'string') return null
  const text = value.trim()
  if (!text) return null
  const match = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d+))?(Z|[+-]\d{2}:?\d{2})?$/.exec(text)
  if (!match) {
    const fallback = Date.parse(text)
    return Number.isFinite(fallback) ? fallback : null
  }
  const [, base, fraction = '', zone = 'Z'] = match
  const millis = Number(`${fraction}000`.slice(0, 3))
  const parsed = Date.parse(`${base}.${String(millis).padStart(3, '0')}${zone}`)
  return Number.isFinite(parsed) ? parsed : null
}

/**
 * 两份「带时间戳的帧」谁更新：``incoming`` 是否严格早于 ``existing``。
 *
 * socket.io 侧比的是实体的 ``last_updated``，``/ws/runtime`` 侧比的是 hub 归一后的
 * ``updatedAt`` / ``lastChanged`` —— 字段名不同、判据必须是同一份实现，否则两条通道
 * 对「旧帧」的处理会出现分歧（一条丢弃、另一条把界面推回过去）。
 *
 * 任一侧缺时间戳时返回 ``false``：拿不到凭据就不判陈旧，宁可多合并一次也不丢真实更新。
 */
export function isOlderFrameTimestamp(incoming: unknown, existing: unknown): boolean {
  const incomingMs = parseHaTimestamp(incoming)
  if (incomingMs === null) return false
  const existingMs = parseHaTimestamp(existing)
  return existingMs !== null && incomingMs < existingMs
}
