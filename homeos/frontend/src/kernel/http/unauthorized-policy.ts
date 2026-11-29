/**
 * 401 处理决策的纯函数层。
 *
 * 从 ``client.ts`` 的响应拦截器里抽出：那段逻辑此前只有「模块级单例 + axios 实例」
 * 才跑得起来，于是「并发 401 抢在静默刷新之前把人踢下线」这个 P1 只能靠人眼复查，
 * 改坏了没有任何自动化拦得住。这里只保留判定，副作用（清理会话、跳登录、弹提示）
 * 仍由调用方执行。
 */

/** 连续 401 熔断参数。 */
export interface UnauthorizedCircuitOptions {
  /** 时间窗（毫秒）：窗口外的第一条 401 重新计数。 */
  windowMs: number
  /** 窗口内失败次数超过该值即熔断。 */
  limit: number
}

/** 熔断计数器状态（调用方持有，便于跨请求累计）。 */
export interface UnauthorizedCircuitState {
  count: number
  /** 计数窗口起点（毫秒时间戳）；0 表示尚未开始。 */
  windowStartedAt: number
}

export function createUnauthorizedCircuitState(): UnauthorizedCircuitState {
  return { count: 0, windowStartedAt: 0 }
}

/**
 * 记一次 401 失败，返回「是否应熔断」。
 *
 * 关键约束：**必须在静默刷新失败之后才计入**。首屏会并发发出多条请求
 * （projects / entities / layout / license…），会话过期时它们同时进入 401 分支；
 * 若把「进入分支」当成一次失败，第 4 条还没尝试刷新就被熔断踢下线 ——
 * 一次静默刷新就能恢复的瞬时问题变成了强制重新登录。
 */
export function recordUnauthorizedFailure(
  state: UnauthorizedCircuitState,
  now: number,
  options: UnauthorizedCircuitOptions,
): boolean {
  const windowExpired = !state.windowStartedAt || now - state.windowStartedAt > options.windowMs
  if (windowExpired) {
    state.windowStartedAt = now
    state.count = 0
  }
  state.count += 1
  return state.count > options.limit
}

/** 一次成功响应后重置熔断计数。 */
export function resetUnauthorizedCircuit(state: UnauthorizedCircuitState): void {
  state.count = 0
  state.windowStartedAt = 0
}

/** 401 处理动作：刷新后重试 / 直接拒绝 / 走熔断提示 / 登出跳登录。 */
export type UnauthorizedAction = 'refresh-and-retry' | 'reject' | 'circuit-open' | 'sign-out'

export interface UnauthorizedDecisionInput {
  /** 该请求是否已做过一次刷新重试（``_authRetried``）。 */
  authRetried: boolean
  /** 静默刷新是否成功；未尝试时为 ``null``。 */
  refreshSucceeded: boolean | null
  /** 是否已熔断（由调用方在刷新失败后调用 ``recordUnauthorizedFailure`` 得到）。 */
  circuitOpen: boolean
}

/**
 * 决定这次 401 该做什么。
 *
 * 顺序是这轮修复的核心：**先尝试静默刷新，失败后才计入熔断**。
 * 旧实现先判熔断再刷新，于是并发 401 的第 4 条直接登出。
 */
export function decideUnauthorizedAction(input: UnauthorizedDecisionInput): UnauthorizedAction {
  if (!input.authRetried) return 'refresh-and-retry'
  if (input.refreshSucceeded === true) return 'reject'
  if (input.circuitOpen) return 'circuit-open'
  return 'sign-out'
}

/** 这些 URL 的 401 只表示「凭据/授权本身有问题」，不能按会话过期处理。 */
const AUTH_ENTRY_PATTERNS = ['/auth/login', '/auth/setup', '/auth/mfa/', '/auth/refresh', '/license/'] as const

/**
 * 该 URL 的 401 是否应跳过整条会话过期流程（刷新 / 登出 / 跳登录）。
 *
 * 登录接口返回 401 是「密码错」，不是「会话过期」；刷新接口自己就是刷新动作。
 * 旧实现靠 ``url.includes(...)`` 内联在拦截器里，这里抽出来并加断言覆盖。
 */
export function isAuthEntryUrl(url: string | undefined | null): boolean {
  const text = String(url || '')
  return AUTH_ENTRY_PATTERNS.some((pattern) => text.includes(pattern))
}
