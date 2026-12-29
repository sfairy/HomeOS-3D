/** 「设备上报位置 → 3D 平滑跟随」的共用曲线（上游 `reported-motion.js`）。`reportInterval`：上报间隔的指数平滑，避免单次抖动被当成真实速度。 */

export interface MotionCurve {
  from: number
  to: number
  start: number
  duration: number
  /** 0–2：0 从静止起步，1 匀速，2 追赶快结束时收尾。缺省按线性处理。 */
  tangent?: number
}

interface MotionSample {
  time: number
  position: number
}

/** 同一模型跨帧保留的速度估计与样本窗口。 */
export interface MotionReports {
  samples?: MotionSample[]
  speed?: number
}

const SAMPLE_WINDOW = 3
const MAX_SAMPLE_GAP_MS = 5000
const MIN_DURATION_MS = 120
const MAX_DURATION_MS = 5500

/** 曲线在某时刻的位置（0–100 的百分比空间）。 */
export function motionPosition(motion: MotionCurve, timestamp: number) {
  const progress = Math.max(0, Math.min(1, (timestamp - motion.start) / motion.duration)),
    tangent = motion.tangent,
    eased =
      tangent === undefined ? progress : progress * (tangent + progress * (2 - 2 * tangent + progress * (tangent - 1)))
  return motion.from + (motion.to - motion.from) * eased
}

/** 参考曲线在某时刻的速度（百分比 / 毫秒）。 */
function motionVelocity(motion: MotionCurve | null | undefined, timestamp: number) {
  if (!motion || timestamp >= motion.start + motion.duration) return 0
  const progress = Math.max(0, (timestamp - motion.start) / motion.duration),
    tangent = motion.tangent === undefined ? 1 : motion.tangent,
    slope = tangent + progress * (4 - 4 * tangent + progress * (3 * tangent - 3))
  return ((motion.to - motion.from) / motion.duration) * slope
}

/** 根据上报序列构造下一条运动曲线。 */
export function reportedMotion(
  from: number,
  to: number,
  timestamp: number,
  duration: number,
  reference: MotionCurve | null | undefined,
  reports?: MotionReports | null,
): MotionCurve | null {
  let estimatedDuration = duration
  if (reports) {
    const direction = Math.sign(to - from)
    reports.samples ??= []
    const latest = reports.samples.at(-1),
      gapMs = latest ? timestamp - latest.time : 0
    // 方向翻转、时间倒流、间隔过长（设备掉线后重连）都要清空窗口：这几种情况下旧样本算出来的速度一定是错的，会把跟随动画拉成几秒。
    if (
      ((!latest ||
        !direction ||
        gapMs <= 0 ||
        gapMs > MAX_SAMPLE_GAP_MS ||
        Math.sign(to - latest.position) !== direction) &&
        ((reports.samples = []), (reports.speed = 0)),
      reports.samples.push({ time: timestamp, position: to }),
      reports.samples.length > SAMPLE_WINDOW && reports.samples.shift(),
      reports.samples.length > 1)
    ) {
      const oldest = reports.samples[0],
        windowMs = estimatedDuration / 1.15,
        sampleSpeed = Math.abs((to - oldest.position) / (timestamp - oldest.time)),
        smoothing = 1 - Math.exp(-gapMs / Math.max(700, windowMs))
      reports.speed = reports.speed ? reports.speed + (sampleSpeed - reports.speed) * smoothing : sampleSpeed
      // 用「剩余距离 ÷ 估计速度」重算时长，再夹在 120–5500ms：快到头时自然收尾，慢速起步时不会先冲一下再停。
      const remaining = Math.abs(to - from),
        speed = reports.speed,
        correction = (remaining - speed * windowMs * 1.25) / Math.max(1500, windowMs * 8),
        correctedSpeed = Math.max(speed * 0.6, Math.min(speed * 1.4, speed + correction))
      correctedSpeed > 0 &&
        (estimatedDuration = Math.max(MIN_DURATION_MS, Math.min(MAX_DURATION_MS, remaining / correctedSpeed)))
    }
  }
  if (from === to) return null
  const averageRate = (to - from) / estimatedDuration,
    tangent = Math.max(0, Math.min(2, motionVelocity(reference, timestamp) / averageRate))
  return {
    from,
    to,
    start: timestamp,
    duration: estimatedDuration,
    tangent,
  }
}

/** 上报间隔平滑：非法间隔退回 `fallback`，合法间隔保留 30% 旧值。 */
export function reportInterval(gapMs: number, fallback = 500) {
  if (!(gapMs > 0 && gapMs <= MAX_SAMPLE_GAP_MS)) return fallback
  const clampedGap = Math.max(80, gapMs)
  return Math.max(clampedGap, fallback * 0.7 + clampedGap * 0.3)
}

/** 窗帘轨道极值回弹校正（上游 `reported-motion.js::railCorrection`）。目标开度与实际开度相差 100（例如目标关闭却上报已完全打开）时，设备常用一次回弹把位置瞬时带回；把校正延后到旧反馈过期前（极值情况下立即开始），并覆盖旧曲线。 */
export function railCorrection(
  current: MotionCurve | null | undefined,
  from: number,
  to: number,
  initialPosition: number,
  nowMs: number,
  expiresAt: number,
): MotionCurve {
  if (current?.to === to) return current
  const isFullReversal = to === initialPosition && Math.abs(to - from) === 100
  return {
    from,
    to,
    start: Math.max(nowMs + 900, isFullReversal ? expiresAt : nowMs),
    duration: 400,
  }
}

/** 一次外推行程的轨迹状态（`previewCoverTravel` / `continueCoverTravel`）。 */
export interface CoverTravelState {
  motion: MotionCurve | null
  probe: { until: number; end: number; to: number } | null
  position?: number | null
}

/** 开合设备「已关门」时刻：仅当设备确认合拢且没有梦幻帘歧义时可信。 */
export function coverRailClosedAt(raw: any, dream?: boolean): number | null {
  const memory = raw?.coverMemory
  if (!((!dream || memory?.closedNative === true) && Number.isFinite(memory?.closedAt))) return null
  return memory.closedAt
}

/**
 * 行程时长（ms）：手动配置（5–180s）优先，其次后端学习值（1–600s），最后回退默认值。
 * 普通窗帘与晾衣架按物理开合方向读取 `coverTravel.open/close`。
 */
export function travelMillis(
  raw: any,
  opening: boolean,
  manualSeconds: number | null | undefined,
  fallback = 20000,
): number {
  if (Number.isFinite(manualSeconds) && (manualSeconds as number) >= 5 && (manualSeconds as number) <= 180)
    return (manualSeconds as number) * 1000
  const learned = raw?.coverTravel?.[opening ? 'open' : 'close']
  if (typeof learned === 'number' && Number.isFinite(learned) && learned >= 1 && learned <= 600) return learned * 1000
  return fallback
}

/**
 * 设备已经离开端点多久（ms）。只在「刚离开端点且状态仍为 opening/closing」时返回，
 * 用于把收到第一帧 transient 之前的行程补回来。
 */
export function motionAge(
  raw: any,
  position: number | null,
  direction: number,
  travelMs: number,
  wallNowMs = Date.now(),
): number | null {
  if (raw?.attributes?.assumed_state || position !== (direction === 1 ? 0 : 100)) return null
  if (!['opening', 'closing'].includes(raw?.state)) return null
  const changedAt = Date.parse(raw.lastChanged || raw.last_changed || '')
  const updatedAt = Date.parse(raw.updatedAt || raw.last_updated || '')
  const age = wallNowMs - changedAt
  return updatedAt === changedAt && age >= 0 && age < travelMs ? age : null
}

/** 构造一段完整行程（0–100 空间）。 */
export function coverTravel(from: number, to: number, start: number, travelMs: number): MotionCurve {
  return { from, to, start, duration: Math.max(180, (Math.abs(to - from) / 100) * travelMs) }
}

/** 乐观预览先走半程并开探测窗口；设备有真实反馈时由 `railCorrection` 接管。 */
export function previewCoverTravel(motion: MotionCurve, probeEnabled: boolean): CoverTravelState {
  if (!probeEnabled) return { motion, probe: null }
  const { from, to, start, duration } = motion,
    half = Math.min(900, duration / 2)
  return {
    motion: { ...motion, to: from + Math.sign(to - from) * Math.min(1, Math.abs(to - from) / 2), duration: half },
    probe: { until: start + half, end: start + duration, to },
  }
}

/** 探测窗口结束后把剩余行程续上。 */
export function continueCoverTravel<T extends CoverTravelState>(entry: T, nowMs: number): void {
  if (!entry.probe || nowMs < entry.probe.until) return
  const { until, end, to } = entry.probe
  entry.position = entry.motion?.to ?? entry.position
  entry.motion = { from: entry.position ?? to, to, start: until, duration: Math.max(180, end - until) }
  entry.probe = null
}

/** 未观测到任何位置变化时，给操作状态机的受理截止时间留出回声窗口。 */
export function echoUntil(
  start: number,
  initialPosition: number | null,
  target: number | null,
  travelMs: number,
  observed: boolean,
  deadline: number,
): number {
  if (observed || initialPosition === null || target === null || Math.abs(target - initialPosition) === 100)
    return deadline
  return Math.min(deadline, start + Math.max(180, (travelMs * Math.abs(target - initialPosition)) / 100) + 2000)
}
