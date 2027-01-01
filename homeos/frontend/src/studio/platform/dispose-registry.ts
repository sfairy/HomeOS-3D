/**
 * 显式回收步骤注册表：替代巨型引导闭包里散落的手写 try/catch 回收列表。
 * 按登记顺序执行；单步失败不阻断后续步骤；重复 dispose 幂等。
 */
export type DisposeRelease = () => void

interface RegisteredDisposeStep {
  readonly label: string
  readonly run: DisposeRelease
  released: boolean
}

export class DisposeRegistry {
  readonly scopeName: string
  private readonly steps: RegisteredDisposeStep[] = []
  private disposed = false

  constructor(scopeName = 'dispose') {
    this.scopeName = scopeName
  }

  /** 已登记且尚未释放的步骤数（诊断 / 自测用）。 */
  get size(): number {
    return this.steps.reduce((count, step) => count + (step.released ? 0 : 1), 0)
  }

  /** 是否已执行过回收。 */
  get isDisposed(): boolean {
    return this.disposed
  }

  /**
   * 登记一个回收步骤，返回幂等的提前释放函数。
   * 若注册表已回收，步骤会立即执行，避免释放后新增资源残留。
   */
  register(label: string, run: DisposeRelease): DisposeRelease {
    const step: RegisteredDisposeStep = { label, run, released: false }
    const release = () => {
      if (step.released) return
      step.released = true
      try {
        step.run()
      } catch (error) {
        console.warn(`[${this.scopeName}] dispose step failed: ${label}`, error)
      }
    }
    if (this.disposed) {
      release()
      return () => {}
    }
    this.steps.push(step)
    return release
  }

  /** 按登记顺序执行全部未释放步骤，并清空列表。 */
  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    for (const step of this.steps) {
      if (step.released) continue
      step.released = true
      try {
        step.run()
      } catch (error) {
        console.warn(`[${this.scopeName}] dispose step failed: ${step.label}`, error)
      }
    }
    this.steps.length = 0
  }
}

/** 轻量工厂，便于调用方保持 `DisposeRegistry` 显式依赖形态。 */
export function createDisposeRegistry(scopeName?: string): DisposeRegistry {
  return new DisposeRegistry(scopeName)
}
