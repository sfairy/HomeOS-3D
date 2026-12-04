/** 授权状态快照，会原样交给每个订阅者。 */
type AccessMonitorState = {
  allowed: boolean
  status: string
  message: string
  /** 失败短码（`3D-A01` / `3D-A02` / `3D-A03`），供屏上提示与客服复述。 */
  code?: string
  deadline?: number
}

/** 授权刷新上限：服务端最长给 60s，这里按 30s 折半刷新。 */
const REFRESH_MAX_MS = 30_000

/**
 * 校验失败后的重试间隔（0.9.5）。
 *
 * 旧实现固定 30s：一次网络抖动要等半分钟才恢复，期间户型被「暂时无法验证」盖住。
 * 改成阶梯退避——前几次很快重试，连续失败才逐步放长，最长 15s。
 */
const RETRY_BACKOFF_MS = [3_000, 5_000, 10_000, 15_000]

export function createAccessMonitor({
  requestGrant: requestGrant,
  now: now = () => performance.now(),
  setTimer: setTimer = setTimeout,
  clearTimer: clearTimer = clearTimeout,
}: any) {
  const subscriberSet = new Set<(state: AccessMonitorState) => void>()
  let generation = 0,
    refreshTimer: any,
    expiryTimer: any,
    abortController: any,
    retryIndex = 0
  const checkingState = () => ({
    allowed: false,
    status: 'checking',
    message: '正在验证 3D 交互授权…',
  })
  let currentState: AccessMonitorState = checkingState(),
    isSuspended = false
  /** 当前授权是否仍然有效：有效期内的一次校验失败不该把已加载的户型盖掉。 */
  const isAllowed = () => currentState.allowed && now() < (currentState.deadline ?? 0)
  const publishState = (state: any) => {
    currentState = state
    for (const listener of subscriberSet) listener(currentState)
  }
  function clearTimers() {
    ;(generation += 1), (retryIndex = 0), clearTimer(refreshTimer), clearTimer(expiryTimer)
    abortController?.abort('lifecycle'), (abortController = null)
  }
  async function refreshGrant() {
    if (!subscriberSet.size || isSuspended) return
    const requestGeneration = ++generation,
      startedAt = now(),
      controller = new AbortController()
    abortController?.abort('lifecycle'), (abortController = controller)
    try {
      const grant = await requestGrant(controller.signal)
      if (requestGeneration !== generation || !subscriberSet.size || isSuspended) return
      const validFor = Math.min(60000, Number(grant?.validForSeconds) * 1000)
      if (grant?.allowed !== true || !Number.isFinite(validFor) || validFor <= 0)
        throw Object.assign(new Error('invalid grant'), {
          status: 403,
        })
      const deadline = startedAt + validFor,
        remainingMs = deadline - now()
      if (remainingMs <= 0) throw new Error('grant response arrived too late')
      retryIndex = 0
      clearTimer(expiryTimer),
        (expiryTimer = setTimer(() => {
          publishState({
            allowed: false,
            status: 'checking',
            message: '正在重新验证 3D 交互授权…',
          })
        }, remainingMs)),
        publishState({
          allowed: true,
          status: 'allowed',
          message: '',
          deadline,
        }),
        (refreshTimer = setTimer(refreshGrant, Math.min(REFRESH_MAX_MS, Math.max(100, remainingMs / 2))))
    } catch (grantError: any) {
      if (requestGeneration !== generation || !subscriberSet.size || isSuspended) return
      const status = grantError?.status
      // 只有「确定性拒绝」或「当前授权已经过期」才改状态：否则一次偶发的校验失败
      // 会把仍在有效期内的户型打成 unavailable，用户看到的就是莫名被遮挡。
      if (status === 401 || status === 403 || !isAllowed()) {
        clearTimer(expiryTimer)
        publishState(
          status === 403
            ? {
                allowed: false,
                status: 'denied',
                code: '3D-A02',
                message: '3D 交互授权不可用，请在授权信息中查看。',
              }
            : {
                allowed: false,
                status: 'unavailable',
                code: status === 401 ? '3D-A01' : '3D-A03',
                message: status === 401 ? '登录状态已失效，请重新登录。' : '连接暂时中断，正在重新验证…',
              },
        )
      }
      refreshTimer = setTimer(refreshGrant, RETRY_BACKOFF_MS[Math.min(retryIndex, RETRY_BACKOFF_MS.length - 1)])
      retryIndex += 1
    } finally {
      abortController === controller && (abortController = null)
    }
  }
  return {
    isAllowed,
    retry() {
      if (!(abortController || isSuspended || !subscriberSet.size)) return (clearTimer(refreshTimer), refreshGrant())
    },
    subscribe(subscriber: any) {
      return (
        subscriberSet.add(subscriber),
        subscriber(currentState),
        subscriberSet.size === 1 && refreshGrant(),
        () => {
          subscriberSet.delete(subscriber), subscriberSet.size || (clearTimers(), (currentState = checkingState()))
        }
      )
    },
    suspend() {
      ;(isSuspended = true),
        clearTimers(),
        publishState({
          allowed: false,
          status: 'suspended',
          message: '3D 交互已暂停，返回页面后重新验证授权。',
        })
    },
    resume() {
      ;(isSuspended = false), clearTimers(), publishState(checkingState()), refreshGrant()
    },
  }
}
