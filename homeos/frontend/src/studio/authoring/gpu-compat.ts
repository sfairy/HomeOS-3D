/**
 * GPU 崩溃熔断与「兼容模式」。
 *
 * 为什么需要它：浏览器（实测 Edge 157）的 GPU 进程会因为单次提交过长 / 驱动问题被
 * 看门狗杀掉，之后整个进程以 `--use-gl=disabled` 重启 —— 从那一刻起 WebGL 直接不可用，
 * 用户看到的是「3D 白屏 + 控制台刷 WebGL context 创建失败」，重开页面也只是从头再崩一遍。
 * 这种情况下继续按「最高画质」引导是没意义的：应用得先能跑起来。
 *
 * 策略：
 * 1. 把「GL 不可用」「上下文丢失」记成带时间的**事件**（localStorage，跨页面存活）；
 * 2. 短窗口内连续出现 = 判定为崩溃循环，**下一次引导自动进兼容模式**；
 * 3. 兼容模式只砍可选项（像素比、反射分辨率、阴影图尺寸、着色器预热、阴影烘焙节奏），
 * 不改场景内容与交互 —— 画质下降，但 3D 仍然可用；
 * 4. `?studio-compat=1` 强制开启（没有崩溃也能用），`?studio-compat=0` 强制关闭并清空
 * 事件记录（用户自己修好了浏览器 / 换了机器时的出口）。
 *
 * 只缓存「事件」不缓存「结论」：判定每次现算，浏览器重启后 GL 恢复即自动退出兼容模式。
 */
import { urlFlag } from './render-kit/url-flags'
import {
  GPU_COMPAT_MAX_PIXEL_RATIO as COMPAT_MAX_PIXEL_RATIO_SHARED,
  GPU_COMPAT_OPTOUT_KEY as COMPAT_OPT_OUT_STORAGE_KEY,
  GPU_CRASH_LOOP_THRESHOLD as CRASH_LOOP_THRESHOLD_SHARED,
  GPU_CRASH_LOOP_WINDOW_MS as CRASH_LOOP_WINDOW_MS_SHARED,
  GPU_INCIDENTS_KEY as INCIDENTS_STORAGE_KEY,
  GPU_RESTORE_FAILED_COOLDOWN_MS as RESTORE_FAILED_COOLDOWN_MS_SHARED,
  GPU_RESTORE_FAILED_KEY as RESTORE_FAILED_STORAGE_KEY,
  GPU_RESTORE_PROBATION_KEY as RESTORE_PROBATION_STORAGE_KEY,
  GPU_RESTORE_PROBATION_MS as RESTORE_PROBATION_MS_SHARED,
} from '@/studio/bridge/scene/gpu-compat-state'

export type StudioGpuIncidentKind = 'webgl-unavailable' | 'context-lost'

export interface StudioGpuIncident {
  at: number
  kind: StudioGpuIncidentKind
}

/** 超过一天的事件不再参与判定（昨天的崩溃不该影响今天的启动）。 */
const INCIDENT_TTL_MS = 24 * 60 * 60 * 1000
/**
 * 崩溃循环窗口 / 阈值、观察期、冷却期、像素比上限全部与属性面板共用同一份定义
 * （见 `app/bridge/scene/gpu-compat-state.ts`）—— 两边口径一旦分叉，面板就会在
 * 「其实已经被压」时说没事，或者在「其实没事」时劝用户退出兼容模式。
 */
const CRASH_LOOP_WINDOW_MS = CRASH_LOOP_WINDOW_MS_SHARED
const CRASH_LOOP_THRESHOLD = CRASH_LOOP_THRESHOLD_SHARED
const RESTORE_PROBATION_MS = RESTORE_PROBATION_MS_SHARED
const RESTORE_FAILED_COOLDOWN_MS = RESTORE_FAILED_COOLDOWN_MS_SHARED
/** 同一页面内重复上报的去抖（一次引导可能同时命中多个事件源）。 */
const DUPLICATE_INCIDENT_WINDOW_MS = 5 * 1000

/**
 * 兼容模式判定结果缓存（见 `resolveCompatDecision`）。
 *
 * 为什么缓存：`isStudioCompatMode()` 在 `computeRenderPixelRatio` 等**每帧**都会走的路径上，
 * 现读 localStorage + JSON.parse 是每帧一次分配；写入（`?studio-compat=0` 的清理）更不该每帧做。
 * 5s 的 TTL 对分钟级的崩溃熔断完全够用，记录新事件时再主动失效。
 */
let cachedDecision: { active: boolean; source: StudioCompatSource | null } | null = null
let cachedDecisionAt = 0
let urlResetApplied = false

const DECISION_CACHE_MS = 5000

/** 让下一次判定重算（新事件写入 / 手动清理后调用）。 */
function invalidateCompatDecision(): void {
  cachedDecision = null
}

/**
 * 供**显式要求重算画质**的入口（宿主 `render-quality` 消息）调用。
 *
 * 判定有 5s 缓存，而 `computeRenderPixelRatio` 会走 `isStudioCompatMode()` ——
 * 开关刚被宿主改掉的瞬间重算，读到的仍是旧结论，消息就成了空操作。宿主既然明确
 * 要求重算，就必须先把这个缓存作废。
 */
export function invalidateStudioCompatDecisionCache(): void {
  invalidateCompatDecision()
}

const COMPAT_DISABLED_FLAGS = ['0', 'false', 'off']
const COMPAT_ENABLED_FLAGS = ['1', 'true', 'on']

function readFlag(): string | null {
  try {
    return (urlFlag('studio-compat') || '').toLowerCase() || null
  } catch {
    return null
  }
}

function isUrlForcedOff(): boolean {
  const flag = readFlag()
  return flag !== null && COMPAT_DISABLED_FLAGS.includes(flag)
}

function isUrlForcedOn(): boolean {
  const flag = readFlag()
  return flag !== null && COMPAT_ENABLED_FLAGS.includes(flag)
}

/** localStorage 在隐私模式 / 禁用存储时会抛异常：任何失败都按「没有记录」处理。 */
function storage(): Storage | null {
  try {
    return globalThis.localStorage ?? null
  } catch {
    return null
  }
}

/** 单条记录 → 事件；非法 / 过期返回 null（坏数据不该让整个判定抛异常）。 */
function toIncident(entry: unknown, now: number): StudioGpuIncident | null {
  if (!entry || typeof entry !== 'object') return null
  const record = entry as Partial<StudioGpuIncident>
  const at = Number(record.at)
  const kind = record.kind
  if (!Number.isFinite(at) || now - at > INCIDENT_TTL_MS) return null
  if (kind !== 'webgl-unavailable' && kind !== 'context-lost') return null
  return { at, kind }
}

function parseIncidents(raw: string | null): StudioGpuIncident[] {
  if (!raw) return []
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    const now = Date.now()
    const incidents: StudioGpuIncident[] = []
    for (const entry of parsed) {
      const incident = toIncident(entry, now)
      if (incident) incidents.push(incident)
    }
    return incidents
  } catch {
    return []
  }
}

/** 读取仍在有效期内的崩溃事件（新 → 旧）。 */
export function readStudioGpuIncidents(): StudioGpuIncident[] {
  const store = storage()
  if (!store) return []
  try {
    return parseIncidents(store.getItem(INCIDENTS_STORAGE_KEY)).sort((left, right) => right.at - left.at)
  } catch {
    return []
  }
}

/**
 * 记录一次 GPU 相关故障。同一秒内重复上报（例如引导里多个探测点同时失败）只留一条。
 * 写入失败静默：熔断是「锦上添花」，不能因为它让引导报错。
 */
export function recordStudioGpuIncident(kind: StudioGpuIncidentKind): void {
  const store = storage()
  if (!store) return
  // 观察期内又把上下文搞丢了 = 这次「还原完整画质」撑不住：先定下结论再照常记事件
  //（事件仍保留，便于以后判断是不是真的修好了）。
  kind === 'context-lost' && isRestoreProbationActive() && markRestoreFailed()
  const now = Date.now()
  const incidents = readStudioGpuIncidents()
  const isDuplicate = incidents.some(
    (incident) => incident.kind === kind && now - incident.at < DUPLICATE_INCIDENT_WINDOW_MS,
  )
  if (isDuplicate) return
  try {
    store.setItem(INCIDENTS_STORAGE_KEY, JSON.stringify([{ at: now, kind }, ...incidents].slice(0, 20)))
  } catch {
    /* 配额满 / 被禁用：放弃这次记录 */
  }
  // 新事件可能刚好跨过熔断阈值：让下一次判定立刻重算，不等 TTL。
  invalidateCompatDecision()
}

/** 清空崩溃事件（用户显式关闭兼容模式时调用，等价于「我认为已经修好了」）。 */
export function clearStudioGpuIncidents(): void {
  try {
    storage()?.removeItem(INCIDENTS_STORAGE_KEY)
  } catch {
    /* 清不掉就让它自然过期 */
  }
  invalidateCompatDecision()
}

/** 读取「用户已确认修好」的时间点；没有 / 坏数据按 0 处理（即所有事件都算数）。 */
function readCompatOptOutAt(): number {
  const store = storage()
  if (!store) return 0
  try {
    const optOutAt = Number(store.getItem(COMPAT_OPT_OUT_STORAGE_KEY))
    return Number.isFinite(optOutAt) && optOutAt > 0 ? optOutAt : 0
  } catch {
    return 0
  }
}

/**
 * 记下「从现在起重新开始计数」。
 *
 * 只写时间点、不删键：以后仍能在不改变语义的前提下让用户手动复位（改成 `0`）。
 */
function markCompatOptOut(): void {
  try {
    storage()?.setItem(COMPAT_OPT_OUT_STORAGE_KEY, String(Date.now()))
  } catch {
    /* 写不进去也别抛：本页面的事件已经清空，至少这次能恢复清晰 */
  }
}

/**
 * 退出兼容模式（「还原完整画质」按钮 / `?studio-compat=0`）。
 *
 * 两件事一起做：清掉当前事件，再打一个时间点让**舞台 iframe**（另一个 bundle 实例）
 * 也重新判定 —— 它靠 `storage` 事件当场收到，不用刷新页面，也不用等 5s 缓存过期。
 * 同时开启 60s 观察期：满画质真的撑得住才算修好，撑不住会自动退回兼容模式
 *（见 `recordStudioGpuIncident`）。
 */
export function exitStudioCompatMode(): void {
  markCompatOptOut()
  clearStudioGpuIncidents()
  try {
    const store = storage()
    store?.setItem(RESTORE_PROBATION_STORAGE_KEY, String(Date.now()))
    store?.removeItem(RESTORE_FAILED_STORAGE_KEY)
  } catch {
    /* 写不进去也别抛：本页事件已清空，至少这次能恢复清晰 */
  }
  invalidateCompatDecision()
}

function readTimestamp(key: string): number {
  const store = storage()
  if (!store) return 0
  try {
    const value = Number(store.getItem(key))
    return Number.isFinite(value) && value > 0 ? value : 0
  } catch {
    return 0
  }
}

/** 观察期是否还在（退出兼容模式后的 60s）。 */
function isRestoreProbationActive(): boolean {
  const probationAt = readTimestamp(RESTORE_PROBATION_STORAGE_KEY)
  return probationAt > 0 && Date.now() - probationAt <= RESTORE_PROBATION_MS
}

/** 观察期内又崩了：记下「恢复失败」并结束观察期。 */
function markRestoreFailed(): void {
  try {
    const store = storage()
    store?.setItem(RESTORE_FAILED_STORAGE_KEY, String(Date.now()))
    store?.removeItem(RESTORE_PROBATION_STORAGE_KEY)
  } catch {
    /* 写不进去就靠事件列表兜底 */
  }
  invalidateCompatDecision()
}

/** 「还原完整画质」是否在冷却中（刚崩过，不建议马上再试）。 */
export function isStudioCompatRestoreCoolingDown(): boolean {
  const failedAt = readTimestamp(RESTORE_FAILED_STORAGE_KEY)
  return failedAt > 0 && Date.now() - failedAt <= RESTORE_FAILED_COOLDOWN_MS
}

/**
 * 撤销一条刚记录的故障 —— 上下文**恢复成功**时调用。
 *
 * 一次 GPU 复位后浏览器会把上下文还回来（`webglcontextrestored`），画面自己恢复了，
 * 就不该算进「崩溃循环」；否则一次「睡眠唤醒 / 显示器切换」造成的瞬时丢失会累积成
 * 分钟级的永久低画质。真正把 GL 打没的崩溃不会触发 restored，事件照旧累计。
 */
export function forgiveStudioGpuIncident(kind: StudioGpuIncidentKind, withinMs = 60 * 1000): void {
  const store = storage()
  if (!store) return
  const now = Date.now()
  let hasForgiven = false
  const remaining = readStudioGpuIncidents().filter((incident) => {
    if (incident.kind !== kind || now - incident.at > withinMs) return true
    hasForgiven = true
    return false
  })
  if (!hasForgiven) return
  try {
    store.setItem(INCIDENTS_STORAGE_KEY, JSON.stringify(remaining))
  } catch {
    /* 写不进去就让它自然过期 */
  }
  invalidateCompatDecision()
}

/** 窗口内连续崩溃 → true。用户声明「已修好」之前的旧事件不参与判定。 */
export function isStudioGpuCrashLoop(): boolean {
  const now = Date.now()
  const optOutAt = readCompatOptOutAt()
  const recent = readStudioGpuIncidents().filter(
    (incident) => now - incident.at <= CRASH_LOOP_WINDOW_MS && incident.at > optOutAt,
  )
  return recent.length >= CRASH_LOOP_THRESHOLD
}

/**
 * 兼容模式判定结果（带短 TTL 缓存）。
 */
/** 兼容模式来源，供日志 / 提示区分「用户强制」「自动熔断」「刚恢复就崩」。 */
export type StudioCompatSource = 'url' | 'crash-loop' | 'restore-failed'

function resolveCompatDecision(): { active: boolean; source: StudioCompatSource | null } {
  const now = Date.now()
  if (cachedDecision && now - cachedDecisionAt < DECISION_CACHE_MS) return cachedDecision
  let decision: { active: boolean; source: StudioCompatSource | null }
  if (isUrlForcedOff()) {
    // 硬关闭 = 用户认为自己已经修好了：清一次事件并记下时间点，
    // 避免下次引导又被同一批旧事件自动熔断。
    if (!urlResetApplied) {
      urlResetApplied = true
      exitStudioCompatMode()
    }
    decision = { active: false, source: null }
  } else if (isUrlForcedOn()) {
    decision = { active: true, source: 'url' }
  } else if (isStudioCompatRestoreCoolingDown()) {
    // 上次「还原完整画质」把 GPU 又搞崩了：这段时间内直接按兼容模式跑，别再赌一次。
    decision = { active: true, source: 'restore-failed' }
  } else {
    const isLoop = isStudioGpuCrashLoop()
    decision = { active: isLoop, source: isLoop ? 'crash-loop' : null }
  }
  cachedDecision = decision
  cachedDecisionAt = now
  return decision
}

/** 当前是否处于兼容模式（结论按 5s 缓存，见 `resolveCompatDecision`）。 */
export function isStudioCompatMode(): boolean {
  return resolveCompatDecision().active
}

/** 兼容模式来源，供日志 / 提示区分「用户强制」「自动熔断」「刚恢复就崩」。 */
export function studioCompatModeSource(): StudioCompatSource | null {
  return resolveCompatDecision().source
}

/**
 * 监听「兼容模式开关被外部文档改动」，并在下一次判定前让缓存失效。
 *
 * 为什么需要：退出兼容模式的按钮在宿主属性面板里，兼容模式判定却活在舞台 iframe
 * （独立 bundle / 独立文档）。同源不同文档之间只有两样东西共享：localStorage 和
 * `storage` 事件 —— 用后者补上「立即重算像素比」，不用轮询也不用刷新页面。
 * 同文档写入（例如舞台自己的 `?studio-compat=0`）不会触发事件，但那种情况在引导期
 * 就算好了，不需要回调。
 */
export function bindStudioCompatChange(onChange: () => void): () => void {
  if (typeof window === 'undefined') return () => {}
  const handleStorage = (storageEvent: StorageEvent) => {
    const changedKey = storageEvent.key
    // `key === null` 代表 `localStorage.clear()`：一律当作相关，宁可多算一次。
    if (changedKey !== null && changedKey !== COMPAT_OPT_OUT_STORAGE_KEY && changedKey !== INCIDENTS_STORAGE_KEY) return
    invalidateCompatDecision()
    onChange()
  }
  window.addEventListener('storage', handleStorage)
  return () => window.removeEventListener('storage', handleStorage)
}

/** 兼容模式下给用户看的一句话（含退出方式）。 */
export const STUDIO_COMPAT_NOTICE =
  '已启用 3D 兼容模式：画质已降低以避免 GPU 反复崩溃（像素比 / 反射 / 阴影图 / 着色器预热）。在属性面板「渲染分辨率」里点「还原完整画质」即可恢复。'

/**
 * 兼容模式下的像素比上限。
 *
 * 像素面积是 GPU 压力最直接的一阶项（DPR 2 → 4 倍像素），先压到 1；
 * 其余预算（反射、阴影）各自在自己的策略函数里收口。
 * 数值定义在 `app/bridge/scene/gpu-compat-state.ts`，属性面板要用它推算「被压到几倍」。
 */
export const STUDIO_COMPAT_MAX_PIXEL_RATIO = COMPAT_MAX_PIXEL_RATIO_SHARED

/** 兼容模式下的太阳光阴影图尺寸上限。 */
export const STUDIO_COMPAT_SUN_SHADOW_MAP_SIZE = 1024

/** 兼容模式下的地面反射清晰度上限（256 是反射链路最省的档位）。 */
export const STUDIO_COMPAT_REFLECTION_RESOLUTION = 256

export const STUDIO_COMPAT_CAPTURES_PER_SYNC = 1
