/** P5（部分）：stage pagehide 回收的可门禁小块。 */
import { DisposeRegistry } from '@/studio/platform/dispose-registry'

export type StageDisposeStep = {
  label: string
  run: () => void
}

/** 顺序执行回收步骤；单步失败不阻断后续（显存/上下文可能已丢失）。 */
export function runStageDisposeSteps(steps: StageDisposeStep[]): void {
  const registry = new DisposeRegistry('stage-pagehide')
  for (const step of steps) registry.register(step.label, step.run)
  registry.dispose()
}
