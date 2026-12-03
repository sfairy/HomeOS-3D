/**
 * 展示端「原页恢复」（上游 `display-recovery.js`）。
 *
 * ## 解决什么
 *
 * 墙屏 / 平板在弱网或路由器重启后，REST 刷新会连续失败。旧行为是弹一个「重新加载」
 * 或直接 `location.reload()`：整页重来意味着 3D 场景重建（几秒黑屏），而且会丢掉
 * 用户正在看的弹窗与楼层。0.9.2 改成**在原页内退避重试**：临时性错误（网关 5xx、
 * 传输中断）自动重试；确定性拒绝（未授权 / UI 方案受限）才交回上层处理。
 *
 * ## 边界
 *
 * - 「临时」= 没有 HTTP 状态码的传输失败，或 502/503/504；408/429 不在此列（它们
 *   带明确的等待语义，由调用方决定）；
 * - 授权/许可类错误**绝不重试**：重试只会把「未激活」刷成一片失败请求；
 * - 退避：启动阶段（仍在首屏加载）1–2 s 快速重试最多 4 次，之后 2–6 s，封顶 6 s。
 *
 * ## 与「资源级重试」的区别
 *
 * 这里只负责**刷新周期**的恢复；单张图片 / 单路摄像头各自的加载失败仍由它们自己的
 * 重试逻辑处理，两者互不吞噬。
 */

export interface DisplayRecoveryResource {
  state: 'opening' | 'live' | 'retry'
  retire?: () => void
}

export interface DisplayRecoveryOptions {
  /** 重新拉取一次展示内容；抛错表示仍失败。 */
  refresh: (interrupted: boolean) => Promise<void>
  /**
   * 恢复状态变化（横幅/提示用）。
   * `interrupted` = 正在中断恢复；`haOffline` = 只是 Home Assistant 侧断开（本地内容仍可看）。
   */
  notify: (interrupted: boolean, haOffline: boolean) => void
  /** 确定性失败（授权/许可）：交回上层，停止重试。 */
  block: (error: unknown) => void
  /** 是否仍在首屏加载阶段（决定退避区间）。 */
  isStarting?: () => boolean
  clock?: { setTimeout: typeof setTimeout; clearTimeout: typeof clearTimeout }
}

export interface DisplayRecovery {
  /** 立即尝试一次恢复（幂等：并发调用会复用同一次）。 */
  check: () => Promise<void> | undefined
  /** 0.9.4 名字：重新校验一次（`check` 的同义词，语义是「网络/前台恢复」）。 */
  revalidate: () => Promise<void> | undefined
  /** 某个资源失败（可选传 key，用于按资源重试）。 */
  lost: (key?: string) => void
  /** 确定性拒绝：停止一切重试。 */
  deny: (error: unknown) => void
  readonly stopped: boolean
  readonly interrupted: boolean
  /** 是否有待执行的重试（横幅/提示可据此显示「正在重连」）。 */
  readonly retryPending: boolean
  /** 是否只缺 Home Assistant 连接（本地内容仍可展示）。 */
  readonly haOffline: boolean
  readonly epoch: number
  readonly controlsAvailable: boolean
  /** 资源开始加载；返回 `false` 表示当前处于恢复态，调用方应先挂起。 */
  opening: (key: string, retire?: () => void) => boolean
  /** 资源加载成功。`ok === false` 视为失败。 */
  snapshot: (key: string, ok: boolean) => void
  forget: (key: string) => void
  pause: () => void
  resume: () => void
}

/** 是否属于「过一会儿自己会好」的错误。 */
export function isTemporaryDisplayError(error: unknown): boolean {
  const record = error as { code?: unknown; status?: unknown; displayTransport?: unknown } | null
  // 授权 / 许可类：重试没有意义（越试越像在爆破）。
  if (record?.code === 'UI_PACK_RESTRICTED' || record?.code === 'LICENSE_RESTRICTED') return false
  if (typeof record?.status === 'number') return [502, 503, 504].includes(record.status)
  // 没有状态码 = 传输层失败（断网、连接被重置）；`displayTransport` 是调用方的显式标记。
  return record?.displayTransport === true || record?.status === undefined
}

export function createDisplayRecovery({
  refresh,
  notify,
  block,
  isStarting = () => false,
  clock = globalThis,
}: DisplayRecoveryOptions): DisplayRecovery {
  const resources = new Map<string, DisplayRecoveryResource>()
  let retrying = false
  let stopped = false
  let paused = false
  let interrupted = false
  let epoch = 0
  let attempts = 0
  let timer: ReturnType<typeof setTimeout> | null = null
  let inflight: Promise<void> | null = null

  const hasDeadResources = () => retrying || [...resources.values()].some((item) => item.state !== 'live')

  /** 只缺 HA 连接：没有任何资源因为「非 HA」原因失败。 */
  const onlyHaOffline = () =>
    !stopped &&
    !paused &&
    !retrying &&
    [...resources.entries()].some(([key]) => key.startsWith('ha')) &&
    [...resources.values()].every((item) => item.state === 'live' || item.state === 'retry')

  function publish(): void {
    if (!hasDeadResources()) {
      interrupted = false
      attempts = 0
    }
    notify(interrupted, onlyHaOffline())
  }

  function clearTimer(): void {
    if (timer !== null) clock.clearTimeout(timer)
    timer = null
  }

  function schedule(): void {
    if (timer !== null || paused || stopped) return
    attempts += 1
    const delay = isStarting() && attempts <= 4 ? Math.min(attempts * 1000, 2000) : Math.min(attempts * 2000, 6000)
    timer = clock.setTimeout(run, delay)
  }

  function lost(key?: string): void {
    if (stopped) return
    retrying = interrupted = true
    epoch += 1
    if (key && !resources.has(key)) resources.set(key, { state: 'retry' })
    for (const resource of key ? [resources.get(key)!] : resources.values()) {
      if (resource.state !== 'retry') {
        resource.state = 'retry'
        resource.retire?.()
      }
    }
    publish()
    schedule()
  }

  function deny(error: unknown): void {
    if (stopped) return
    stopped = true
    clearTimer()
    resources.clear()
    block(error)
  }

  function run(): Promise<void> | undefined {
    clearTimer()
    if (inflight || stopped || paused) return inflight ?? undefined
    const snapshotEpoch = epoch
    inflight = (async () => {
      try {
        await refresh(interrupted)
        if (snapshotEpoch !== epoch || stopped || paused) return
        retrying = false
        for (const [key, resource] of [...resources]) {
          if (resource.state === 'retry' && resources.get(key) === resource) resource.state = 'opening'
        }
        publish()
      } catch (error) {
        if (stopped || paused) return
        if (isTemporaryDisplayError(error)) lost()
        else deny(error)
      }
    })().finally(() => {
      inflight = null
      if (retrying && !stopped && !paused) schedule()
    })
    return inflight
  }

  return {
    check: run,
    revalidate: run,
    lost,
    deny,
    get stopped() {
      return stopped
    },
    get interrupted() {
      return interrupted
    },
    get retryPending() {
      return timer !== null
    },
    get haOffline() {
      return onlyHaOffline()
    },
    get epoch() {
      return epoch
    },
    get controlsAvailable() {
      return !stopped && !paused && !hasDeadResources()
    },
    opening(key, retire) {
      if (stopped || paused || retrying) {
        if (!stopped) resources.set(key, { state: 'retry', retire })
        return false
      }
      resources.set(key, { state: 'opening', retire })
      return true
    },
    snapshot(key, ok) {
      const resource = resources.get(key)
      if (!resource || resource.state === 'retry') return
      if (!ok) {
        lost(key)
        return
      }
      resource.state = 'live'
      publish()
    },
    forget(key) {
      resources.delete(key)
      if (!stopped) publish()
    },
    pause() {
      paused = true
      clearTimer()
    },
    resume() {
      paused = false
    },
  }
}
