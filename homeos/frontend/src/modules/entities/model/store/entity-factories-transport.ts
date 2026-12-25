import { createEntitySocketSyncState } from '@/modules/entities/model/ws-subscription'
import type { EntitySocketSyncState, EntityTransportDeps } from '@/modules/entities/model/entity'
import { handleEntityFallbackFailure } from '@/modules/entities/model/sync-guards'
import type { Socket } from 'socket.io-client'
import {
  bindEntitySocketHandlers,
  buildEntitySocketAuth,
  buildEntitySocketOptions,
  buildEntitySocketUrl,
} from '@/modules/entities/model/store/ws'
export function createEntityTransport(deps: EntityTransportDeps) {
  let socket: Socket | null = null
  let preloadPromise: Promise<boolean> | null = null
  let currentSync: EntitySocketSyncState | null = null
  let hydratedOnce = false

  function debugCatch(where: string, error: unknown): void {
    deps.logger.debug(`${where}: ${error instanceof Error ? error.message : String(error)}`)
  }
  /** 在途连接 Promise：同一时刻只建一次连（单飞）。 */
  let connectPromise: Promise<void> | null = null
  /** 连接世代：disconnect() 递增；在途 connect() 在 await 之后据此放弃建连。 */
  let connectEpoch = 0

  function connect(): Promise<void> {
    if (deps.isAuthenticated && !deps.isAuthenticated()) return Promise.resolve()
    if (socket?.connected || socket?.active) return Promise.resolve()
    if (connectPromise) return connectPromise

    const epoch = connectEpoch
    const run = doConnect(epoch)
    connectPromise = run
    void run
      .finally(() => {
        if (connectPromise === run) connectPromise = null
      })
      .catch((error: unknown) => debugCatch('实体建连失败', error))
    return run
  }

  function clearExistingSocket(): void {
    if (!socket) return
    try {
      socket.io.removeAllListeners('reconnect_attempt')
      socket.io.removeAllListeners('reconnect')
    } catch (error: unknown) {
      debugCatch('清理旧 socket 监听失败', error)
    }
    socket.removeAllListeners()
    socket.disconnect()
    socket = null
  }

  /** 首连始终 hydrate，缩短白屏；重连仅当内存空/stale 时再 hydrate。 */
  async function hydrateCacheIfNeeded(): Promise<boolean> {
    const needsCacheHydrate = !hydratedOnce || deps.totalCount.value === 0 || deps.refs.entitiesStale?.value === true
    if (!needsCacheHydrate) return true
    const cacheHydrated = await deps.hydrateFromEntityCache().catch((e: unknown) => {
      const msg = e instanceof Error ? e.message : String(e)
      deps.logger.debug(`实体缓存 hydrate 失败: ${msg}`)
      return false
    })
    hydratedOnce = true
    return cacheHydrated
  }

  /** 动态加载 socket.io-client 与 msgpack parser。失败只记 warn 并返回 null，由调用方放弃本次建连。 */
  async function loadSocketIoModules(): Promise<{
    ioClient: typeof import('socket.io-client').io
    msgpackParser: unknown
  } | null> {
    try {
      const [socketIoModule, msgpackParserModule] = await Promise.all([
        import('socket.io-client'),
        import('socket.io-msgpack-parser'),
      ])
      return {
        ioClient: socketIoModule.io,
        msgpackParser: (msgpackParserModule as { default?: unknown }).default,
      }
    } catch (importError: unknown) {
      deps.logger.warn(
        `实体传输层动态加载 socket.io 失败: ${importError instanceof Error ? importError.message : String(importError)}`,
      )
      return null
    }
  }

  function broadcastWsReconnectAttempt(targetSocket: Socket): void {
    targetSocket.on('reconnect_attempt', (attempt: number) => {
      try {
        window.dispatchEvent(new CustomEvent('homeos:ws-reconnect', { detail: { attempt } }))
      } catch (error: unknown) {
        debugCatch('派发 ws-reconnect 事件失败', error)
      }
    })
  }

  /** 真正执行建连。hydrate 可能耗时（IndexedDB），期间若发生 disconnect() / 登出，epoch 变了就放弃本次建连，避免建出一个「已登出仍在连」的 socket。 */
  async function doConnect(epoch: number): Promise<void> {
    clearExistingSocket()
    const cacheHydrated = await hydrateCacheIfNeeded()
    if (epoch !== connectEpoch) return
    if (deps.isAuthenticated && !deps.isAuthenticated()) return

    if (!cacheHydrated || deps.totalCount.value < 50) {
      startParallelPreload().catch((e: unknown) => {
        const msg = e instanceof Error ? e.message : String(e)
        deps.logger.debug(`实体并行预热失败: ${msg}`)
      })
    }

    // 只有「本会话已经收到过事件」才声明基线：仅靠缓存 hydrate 不足以证明本地是最新的（缓存可能是几小时前的，而 since 只回放最近 60s）。
    const socketAuth = buildEntitySocketAuth(
      deps.track.lastSocketEventAt,
      deps.track.lastEventId,
      deps.track.lastSocketEventAt > 0,
    )
    const socketIoModules = await loadSocketIoModules()
    if (!socketIoModules || epoch !== connectEpoch) return
    const connectedSocket = socketIoModules.ioClient(
      buildEntitySocketUrl(),
      buildEntitySocketOptions(socketAuth, socketIoModules.msgpackParser),
    )
    socket = connectedSocket
    broadcastWsReconnectAttempt(connectedSocket)

    const sync = createEntitySocketSyncState() as EntitySocketSyncState
    currentSync = sync
    sync.loadingFallbackTimer = setTimeout(async () => {
      if (!deps.loading.value) return
      if (deps.totalCount.value > 0) {
        deps.loading.value = false
        return
      }
      const ok = await deps.fetchEntitiesFallback('WebSocket 同步超时')
      deps.loading.value = false
      if (!ok) {
        deps.logger.warn('实体同步超时,已解除加载遮罩(可稍后自动恢复)')
        handleEntityFallbackFailure('WebSocket 同步超时', null, deps.refs)
      }
    }, 12000)

    bindEntitySocketHandlers(
      connectedSocket,
      {
        logger: deps.logger,
        getInitialStatesWaitMs: deps.getInitialStatesWaitMs,
        getPreloadPromise: () => preloadPromise,
        refs: deps.refs,
        entities: deps.entities,
        track: deps.track,
        actions: deps.actions,
        listeners: deps.listeners,
      },
      sync,
    )
    deps.onTransportReady?.()
  }

  function disconnect(): void {
    // 递增世代：在 await hydrate 的 connect() 会据此放弃；紧随其后的 connect() 能立刻重新发起。
    connectEpoch += 1
    connectPromise = null
    if (deps.persistCacheDirty?.()) {
      deps.persistEntityCacheNow().catch((e: unknown) => {
        const msg = e instanceof Error ? e.message : String(e)
        deps.logger.debug('断开连接时实体缓存写入失败', msg)
      })
    }
    deps.cancelPersistCacheTimer()
    if (currentSync?.loadingFallbackTimer) {
      clearTimeout(currentSync.loadingFallbackTimer)
      currentSync.loadingFallbackTimer = null
    }
    currentSync = null
    if (socket) {
      socket.disconnect()
      socket = null
    }
    deps.clearHaDisconnectDebounce()
    deps.clearHaStatusProbe?.()
    deps.setConnected(false)
  }

  function startParallelPreload(): Promise<boolean> {
    if (preloadPromise) return preloadPromise
    preloadPromise = deps.fetchEntitiesFallback('并行预热', { quiet: true }).finally(() => {
      preloadPromise = null
    })
    return preloadPromise
  }

  function getSocket(): Socket | null {
    return socket
  }

  return {
    connect,
    disconnect,
    startParallelPreload,
    getSocket,
  }
}
