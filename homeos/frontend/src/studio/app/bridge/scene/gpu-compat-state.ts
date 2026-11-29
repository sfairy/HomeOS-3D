/**
 * 3D 兼容模式的**共享状态层**（零依赖叶子模块）。
 *
 * 为什么单独成一个文件：兼容模式的判定活在舞台 iframe / 创作页的 authoring 层
 * （`studio-gpu-compat.ts`），而「还原完整画质」按钮在宿主属性面板
 * （`app/bridge/editor.ts`）。若后者直接 import 前者，会把 authoring 的整条依赖链
 * （渲染器、帧循环、资源策略…）拉进属性面板的模块图 —— 实测会形成环，App 外壳里
 * 的组件在求值阶段变成 `undefined`，**整个舞台白屏且控制台零报错**。
 *
 * 所以这里只放「量」和「纯读写」：键名、时间窗口、以及几个不依赖任何运行时的函数。
 * `studio-gpu-compat.ts` 与 `editor.ts` 都只依赖本文件，谁也不再 import 谁。
 */

/** 键：GPU 故障事件列表（新 → 旧，最多 20 条）。 */
export const GPU_INCIDENTS_KEY = 'homeos.studio.gpu-incidents.v1'
/** 键：用户点过「还原完整画质」的时间点；此前的事件不再计入熔断。 */
export const GPU_COMPAT_OPTOUT_KEY = 'homeos.studio.gpu-compat-optout.v1'
/** 键：正在观察满画质是否撑得住的时间点。 */
export const GPU_RESTORE_PROBATION_KEY = 'homeos.studio.gpu-restore-probation.v1'
/** 键：满画质把 GPU 又搞崩了的时间点。 */
export const GPU_RESTORE_FAILED_KEY = 'homeos.studio.gpu-restore-failed.v1'

/** 观察期：退出兼容模式后多久内再崩一次就算「恢复失败」。 */
export const GPU_RESTORE_PROBATION_MS = 60 * 1000
/** 恢复失败后多久内不建议再试满画质。 */
export const GPU_RESTORE_FAILED_COOLDOWN_MS = 30 * 60 * 1000
/** 崩溃循环的判定窗口与阈值（与 `studio-gpu-compat.ts` 共用，避免两边口径分叉）。 */
export const GPU_CRASH_LOOP_WINDOW_MS = 10 * 60 * 1000
export const GPU_CRASH_LOOP_THRESHOLD = 2
/** 兼容模式下的像素比上限（与 `studio-gpu-compat.ts` 的 `STUDIO_COMPAT_MAX_PIXEL_RATIO` 同值）。 */
export const GPU_COMPAT_MAX_PIXEL_RATIO = 1

/**
 * 属性面板要展示的原因。
 *
 * - `url`：地址栏 `?studio-compat=1` 强制开启；
 * - `restore-failed`：上次点「还原完整画质」把 GPU 又搞崩了，已自动退回；
 * - `crash-loop`：近期真实崩溃累积触发熔断。
 */
export type HostCompatReason = 'url' | 'restore-failed' | 'crash-loop'

function store(): Storage | null {
  try {
    return globalThis.localStorage ?? null
  } catch {
    return null
  }
}

/** 读一个时间戳键；缺失 / 脏数据按 0（= 从未发生）。 */
export function readCompatTimestamp(key: string): number {
  const storage = store()
  if (!storage) return 0
  try {
    const value = Number(storage.getItem(key))
    return Number.isFinite(value) && value > 0 ? value : 0
  } catch {
    return 0
  }
}

/** 「还原完整画质」是否处在冷却中（刚崩过，不建议马上再试）。 */
export function isCompatRestoreCoolingDown(now = Date.now()): boolean {
  const failedAt = readCompatTimestamp(GPU_RESTORE_FAILED_KEY)
  return failedAt > 0 && now - failedAt <= GPU_RESTORE_FAILED_COOLDOWN_MS
}

/** 3D 兼容模式确实**由熔断触发**吗（宿主侧复算，不依赖舞台内部状态）。
 *
 * 判定必须与 `studio-gpu-compat.ts` 的 `isStudioGpuCrashLoop` 完全同口径，否则面板会
 * 在「其实已经被压」时说没事、或在「其实没事」时劝用户退出兼容模式。
 * 只读 localStorage 与地址栏，不需要 authoring 的任何运行时。
 */
export function isCompatCrashLoopActive(now = Date.now()): boolean {
  const storage = store()
  if (!storage) return false
  let incidents: Array<{ at: number; kind: string }> = []
  try {
    const parsed: unknown = JSON.parse(storage.getItem(GPU_INCIDENTS_KEY) || '[]')
    if (Array.isArray(parsed))
      incidents = parsed.filter(
        (entry): entry is { at: number; kind: string } =>
          !!entry && typeof entry === 'object' && Number.isFinite(Number((entry as { at?: unknown }).at)),
      )
  } catch {
    return false
  }
  const optOutAt = readCompatTimestamp(GPU_COMPAT_OPTOUT_KEY)
  const recent = incidents.filter(
    (incident) => now - Number(incident.at) <= GPU_CRASH_LOOP_WINDOW_MS && Number(incident.at) > optOutAt,
  )
  return recent.length >= GPU_CRASH_LOOP_THRESHOLD
}

/** 兼容模式当前是否生效（= 像素比会被压到 1×）。与舞台侧判定同口径。 */
export function isCompatActive(now = Date.now()): boolean {
  return describeCompatState(now) !== null
}

/** 地址栏 `?studio-compat=1` 是否强制开启（宿主页的查询串会按白名单透传给舞台）。 */
export function isCompatUrlForced(_now = Date.now()): boolean {
  try {
    const flag = String(new URLSearchParams(globalThis.location?.search || '').get('studio-compat') || '').toLowerCase()
    return flag === '1' || flag === 'true' || flag === 'on'
  } catch {
    return false
  }
}

/** 当前兼容模式的原因；`null` 表示兼容模式没生效。 */
export function describeCompatState(now = Date.now()): HostCompatReason | null {
  if (isCompatRestoreCoolingDown(now)) return 'restore-failed'
  if (isCompatUrlForced(now)) return 'url'
  return isCompatCrashLoopActive(now) ? 'crash-loop' : null
}

/**
 * 宿主侧「还原完整画质」：清事件 + 打退避时间点 + 开观察期。
 *
 * 只写 localStorage —— 舞台 iframe 是另一个文档 / 另一个 bundle 实例，靠 `storage`
 * 事件（或 5s 内的判定重算）收到，不需要重建 iframe。
 */
export function requestCompatRestore(now = Date.now()): void {
  const storage = store()
  if (!storage) return
  try {
    storage.setItem(GPU_COMPAT_OPTOUT_KEY, String(now))
    storage.removeItem(GPU_INCIDENTS_KEY)
    storage.setItem(GPU_RESTORE_PROBATION_KEY, String(now))
    storage.removeItem(GPU_RESTORE_FAILED_KEY)
  } catch {
    /* 写不进去也别抛：面板不该因为存储失败而中断渲染 */
  }
}
