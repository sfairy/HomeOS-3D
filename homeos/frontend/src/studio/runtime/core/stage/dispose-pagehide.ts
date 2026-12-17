/** P5（部分）：stage pagehide 回收的可门禁小块。 */

type StageDisposeStep = {
  label: string
  run: () => void
}

/** 顺序执行回收步骤；单步失败不阻断后续（显存/上下文可能已丢失）。 */
export function runStageDisposeSteps(steps: StageDisposeStep[]): void {
  for (const step of steps) {
    try {
      step.run()
    } catch (error) {
      console.warn(`[stage] pagehide dispose failed: ${step.label}`, error)
    }
  }
}
