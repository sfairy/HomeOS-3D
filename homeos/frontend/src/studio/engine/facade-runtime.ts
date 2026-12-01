/**
 * 引擎 facade 的共享运行时：事件总线 + 命令分发 + 状态补齐。
 *
 * ## 为什么总线与运行时在一个文件
 *
 * 总线（`createEventBus`）**只服务**运行时：`facades.ts` 里三个 facade 拿到的
 * `EventBus` 全是运行时 `getBus()` 的产物，仓库里没有第二处 `createEventBus` 调用。
 * 拆成 `event-bus.ts` + `facade-runtime.ts` 两个文件时，读 `facade-runtime` 要先跳到
 * 隔壁理解总线，而总线又只被它用 —— 属于「为了分文件而分文件」。
 *
 * 不依赖 Vue，可在命令式 boot 作用域内安全使用。
 */

/* ------------------------------------------------------------------ *
 * 事件总线：引擎 facade ↔ Vue 壳层
 * ------------------------------------------------------------------ */

export type EventHandler<T = unknown> = (payload: T) => void

export interface EventBus {
  on<T = unknown>(event: string, handler: EventHandler<T>): () => void
  off(event: string, handler: EventHandler): void
  emit<T = unknown>(event: string, payload?: T): void
  clear(): void
}

export function createEventBus(): EventBus {
  const listeners = new Map<string, Set<EventHandler>>()

  return {
    on<T = unknown>(event: string, handler: EventHandler<T>) {
      let set = listeners.get(event)
      if (!set) {
        set = new Set()
        listeners.set(event, set)
      }
      set.add(handler as EventHandler)
      return () => set!.delete(handler as EventHandler)
    },
    off(event: string, handler: EventHandler) {
      listeners.get(event)?.delete(handler)
    },
    emit<T = unknown>(event: string, payload?: T) {
      const set = listeners.get(event)
      if (!set) return
      for (const handler of [...set]) {
        try {
          handler(payload)
        } catch (error) {
          // 单个监听器抛错不能拖垮其余监听器：这里只记录，不向外抛。
          console.warn(`[studio-facade] listener error on "${event}"`, error)
        }
      }
    },
    clear() {
      listeners.clear()
    },
  }
}

/* ------------------------------------------------------------------ *
 * facade 运行时：editor / studio / display 三个 facade 共用
 * ------------------------------------------------------------------ */

export interface FacadeRuntime<TState, TCommand> {
  getBus(): EventBus
  getState(): Readonly<TState>
  registerHandler(handler: ((command: TCommand) => void | Promise<void>) | null): void
  dispatch(command: TCommand): void
  patch(partial: Partial<TState>, normalize?: (next: TState, partial: Partial<TState>) => TState): void
  reset(): void
}

export function createFacadeRuntime<TState, TCommand>(
  createDefaultState: () => TState,
): FacadeRuntime<TState, TCommand> {
  let bus: EventBus | null = null
  // 状态在 `reset()` 时整份重建，因此不用响应式对象 —— 订阅方拿的是 `getState()`
  // 的快照，靠 `'state'` 事件驱动重读。
  let state: TState = createDefaultState()
  let commandHandler: ((command: TCommand) => void | Promise<void>) | null = null

  const getBus = (): EventBus => {
    if (!bus) bus = createEventBus()
    return bus
  }

  return {
    getBus,
    getState: () => state,
    registerHandler(handler) {
      commandHandler = handler
    },
    dispatch(command) {
      void commandHandler?.(command)
      getBus().emit('command', command)
    },
    patch(partial, normalize) {
      // 浅合并 + 可选的 `normalize`：需要深拷贝子对象（history / selection / clipboard）
      // 的 facade 在那边显式展开，避免订阅方拿到被就地改写的同一个对象。
      const merged = { ...state, ...partial }
      state = normalize ? normalize(merged, partial) : merged
      getBus().emit('state', state)
    },
    reset() {
      commandHandler = null
      state = createDefaultState()
      bus?.clear()
      bus = null
    },
  }
}
