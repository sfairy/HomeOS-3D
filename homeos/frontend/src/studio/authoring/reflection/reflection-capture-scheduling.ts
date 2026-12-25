export interface CaptureCandidate {
  /** 可见受体在屏幕上的近似覆盖面积（NDC 半径平方，越大越显眼）。 */
  coverage?: number
  /** 连续被预算推迟的帧数：用来抬高低优先级记录的优先级，避免饿死。 */
  deferredCount?: number
  /** 上一条记录捕获耗时（毫秒）：耗时越高的记录略微降低优先级。 */
  lastCaptureMs?: number
  /** 是否还没有任何捕获（首次出现优先出画）。 */
  hasCapture?: boolean
}

export interface CaptureSelection<T> {
  /** 本帧要重捕的记录。 */
  records: T[]
  /** 本帧被推迟的记录数：>0 时收尾必须继续 requestFrame。 */
  deferred: number
}

/** 运动期被预算推迟的记录沿用旧贴图的最长宽限（毫秒）；超过后隐藏直到重捕完成，避免位姿偏差过大。 */
export const REFLECTION_DEFERRED_CAPTURE_GRACE_MS = 200

function captureRecordPriority(record: CaptureCandidate): number {
  const coverage = Math.max(0, record.coverage || 0),
    deferredCount = record.deferredCount || 0
  // 极小占比的地面降低重捕频率，让大面积的室内/室外地板优先拿到预算。
  const weightedCoverage = coverage < 0.01 ? coverage * 0.35 : coverage
  // 连续被推迟 2 次后强制提升到最高优先级：保证在宽限时间内一定能轮到，不会因覆盖面积小而消失。
  const deferredBoost = deferredCount >= 2 ? 1000 + deferredCount : 1 + deferredCount * 0.5
  const costPenalty = 1 / (1 + Math.min(Math.max(0, record.lastCaptureMs || 0), 60) / 120)
  const uncapturedBoost = record.hasCapture ? 1 : 1.35
  return (weightedCoverage + 0.04) * deferredBoost * costPenalty * uncapturedBoost
}

/**
 * 从变脏的记录里挑出本帧要重捕的那一批（按优先级取前 `budget` 条）。
 *
 * @param records 本帧变脏的记录（已按 eligibility 过滤）。
 * @param budget 每帧最多重捕多少条；传 0 表示本帧全部推迟（交互期自适应降频用）。
 */
export function selectFrameCaptures<T extends CaptureCandidate>(
  records: readonly T[],
  { budget, forceAll = false }: { budget: number; forceAll?: boolean },
): CaptureSelection<T> {
  if (forceAll) return { records: [...records], deferred: 0 }
  const captureLimit = Math.max(0, Math.floor(budget))
  if (captureLimit === 0) return { records: [], deferred: records.length }
  if (records.length <= captureLimit) return { records: [...records], deferred: 0 }
  const ranked = records
    .map((record, index) => ({
      record,
      index,
      priority: captureRecordPriority(record),
    }))
    .sort((left, right) => right.priority - left.priority || left.index - right.index)
  return {
    records: ranked.slice(0, captureLimit).map((entry) => entry.record),
    deferred: records.length - captureLimit,
  }
}
