/** `DisposeRegistry` 行为自检：顺序、幂等、失败隔离、提前释放与回收后登记。 */
import {
  DisposeRegistry,
  createDisposeRegistry,
} from '../../../../homeos/frontend/src/studio/platform/dispose-registry'

const failures: string[] = []
function check(name: string, condition: boolean, detail = '') {
  if (!condition) failures.push(`${name}${detail ? `：${detail}` : ''}`)
}

// ── 1. 按登记顺序执行，重复 dispose 幂等
{
  const order: string[] = []
  const registry = new DisposeRegistry('test-order')
  registry.register('first', () => order.push('first'))
  registry.register('second', () => order.push('second'))
  check('登记后 size 正确', registry.size === 2)
  check('初始未回收', !registry.isDisposed)
  registry.dispose()
  check('顺序执行', order.join(',') === 'first,second')
  check('回收后 size 归零', registry.size === 0)
  check('回收后标记 disposed', registry.isDisposed)
  registry.dispose()
  check('重复 dispose 不重复执行', order.join(',') === 'first,second')
}

// ── 2. 单步失败不阻断后续，并输出告警
{
  const warnings: string[] = []
  const originalWarn = console.warn
  console.warn = (...args: unknown[]) => {
    warnings.push(args.map(String).join(' '))
  }
  try {
    const order: string[] = []
    const registry = new DisposeRegistry('test-failure')
    registry.register('boom', () => {
      order.push('boom')
      throw new Error('boom')
    })
    registry.register('after', () => order.push('after'))
    registry.dispose()
    check('失败后继续回收后续步骤', order.join(',') === 'boom,after')
    check(
      '失败产生带 scope 的告警',
      warnings.some((line) => line.includes('test-failure') && line.includes('boom')),
    )
  } finally {
    console.warn = originalWarn
  }
}

// ── 3. 提前释放句柄幂等，且 dispose 跳过已释放步骤
{
  const order: string[] = []
  const registry = createDisposeRegistry('test-release')
  const release = registry.register('early', () => order.push('early'))
  release()
  release()
  check('提前释放只执行一次', order.join(',') === 'early')
  registry.register('late', () => order.push('late'))
  check('提前释放后 size 只统计未释放项', registry.size === 1)
  registry.dispose()
  check('dispose 不重复执行已释放步骤', order.join(',') === 'early,late')
}

// ── 4. dispose 之后再登记立刻执行
{
  const order: string[] = []
  const registry = new DisposeRegistry('test-late')
  registry.dispose()
  const release = registry.register('lateRegister', () => order.push('lateRegister'))
  check('回收后登记立刻执行', order.join(',') === 'lateRegister')
  release()
  check('返回句柄幂等', order.join(',') === 'lateRegister')
}
// ── 5. stage pagehide 包装仍按顺序且隔离失败
{
  const { runStageDisposeSteps } = await import(
    '../../../../homeos/frontend/src/studio/runtime/core/stage/dispose-pagehide'
  )
  const order: string[] = []
  const originalWarn = console.warn
  console.warn = () => {}
  try {
    runStageDisposeSteps([
      { label: 'a', run: () => order.push('a') },
      {
        label: 'b',
        run: () => {
          throw new Error('b')
        },
      },
      { label: 'c', run: () => order.push('c') },
    ])
  } finally {
    console.warn = originalWarn
  }
  check('pagehide 步骤顺序且失败隔离', order.join(',') === 'a,c')
}

if (failures.length) {
  console.error('DisposeRegistry 自检失败：')
  for (const failure of failures) console.error(`  - ${failure}`)
  process.exit(1)
}
console.log('DisposeRegistry 自检通过')
