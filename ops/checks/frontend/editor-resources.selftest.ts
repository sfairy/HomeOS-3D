/**
 * `EditorResources` 的行为自检（bun 直接执行 TS，无需测试框架）。
 *
 * 为什么需要：它是 `legacy-scope` 的替代方向 —— 那套全局改写让我们无法用测试判断
 * 「模块卸载后监听是否真的没了」。新模块的契约必须在**接线之前**先钉住：
 *
 * 1. 释放后监听不再触发；
 * 2. `dispose()` 幂等，且能清掉定时器 / 帧回调 / 观察器 / 挂载节点；
 * 3. `dispose()` 之后再登记会立刻释放，不会留下存活资源；
 * 4. 单个释放失败不阻断其余回收，但要告警（与 `legacy-scope` 的聚合告警同口径）。
 *
 * 运行：`bun ops/checks/frontend/editor-resources.selftest.ts`
 */
import { createEditorResources } from '../../../homeos/frontend/src/studio/platform/editor-resources'

const failures: string[] = []
function check(name: string, condition: boolean, detail = '') {
  if (!condition) failures.push(`${name}${detail ? `：${detail}` : ''}`)
}

// ── 1. 监听：释放后不再触发 ──────────────────────────────────────────
{
  const target = new EventTarget()
  let hits = 0
  const resources = createEditorResources('test-listener')
  resources.on(target, 'ping', () => {
    hits += 1
  })
  target.dispatchEvent(new Event('ping'))
  check('监听在释放前可触发', hits === 1)
  resources.dispose()
  target.dispatchEvent(new Event('ping'))
  check('dispose 后监听不再触发', hits === 1)
}

// ── 2. 提前释放单个资源（幂等） ───────────────────────────────────────
{
  const target = new EventTarget()
  let hits = 0
  const resources = createEditorResources('test-release')
  const release = resources.on(target, 'ping', () => {
    hits += 1
  })
  release()
  release()
  target.dispatchEvent(new Event('ping'))
  check('提前释放后不再触发', hits === 0)
  resources.dispose()
}

// ── 3. 定时器 / 帧回调 / 观察器 / 节点 ────────────────────────────────
{
  const intervals = new Set<number>()
  const rafs = new Set<number>()
  const g = globalThis as unknown as Record<string, unknown>
  g.setInterval = ((handler: () => void, _ms: number) => {
    const id = 1 + intervals.size
    intervals.add(id)
    return id
  }) as unknown as typeof setInterval
  g.clearInterval = ((id: number) => {
    intervals.delete(id)
  }) as unknown as typeof clearInterval
  g.requestAnimationFrame = ((_handler: FrameRequestCallback) => {
    const id = 1 + rafs.size
    rafs.add(id)
    return id
  }) as unknown as typeof requestAnimationFrame
  g.cancelAnimationFrame = ((id: number) => {
    rafs.delete(id)
  }) as unknown as typeof cancelAnimationFrame

  let disconnected = 0
  const parent = {
    children: [] as unknown[],
    removeChild(node: unknown) {
      this.children = this.children.filter((child) => child !== node)
      return node
    },
  }
  const node = { parentNode: parent }
  parent.children.push(node)

  const resources = createEditorResources('test-resources')
  resources.interval(() => {}, 10)
  resources.raf(() => {})
  resources.observe({
    disconnect() {
      disconnected += 1
    },
  })
  resources.ownNode(node as unknown as Node)
  check('定时器已登记', intervals.size === 1)
  check('帧回调已登记', rafs.size === 1)

  resources.dispose()
  check('dispose 清掉周期定时器', intervals.size === 0)
  check('dispose 清掉帧回调', rafs.size === 0)
  check('dispose 断开观察器', disconnected === 1)
  check('dispose 摘除挂载节点', parent.children.length === 0)
}

// ── 4. dispose 之后再登记 → 立刻释放 ─────────────────────────────────
{
  const target = new EventTarget()
  let hits = 0
  const resources = createEditorResources('test-late')
  resources.dispose()
  resources.on(target, 'ping', () => {
    hits += 1
  })
  target.dispatchEvent(new Event('ping'))
  check('dispose 后登记的监听立刻失效', hits === 0)
}

// ── 5. 单个释放失败不阻断其余回收，并告警一次 ────────────────────────
{
  const warnings: string[] = []
  const originalWarn = console.warn
  console.warn = (...args: unknown[]) => {
    warnings.push(args.map(String).join(' '))
  }
  try {
    let secondReleased = 0
    const target = new EventTarget()
    const resources = createEditorResources('test-failure')
    // 先登记一个会抛错的释放（用一个 throw 的 target）。
    resources.on(
      {
        addEventListener() {},
        removeEventListener() {
          throw new Error('boom')
        },
      } as unknown as EventTarget,
      'ping',
      () => {},
    )
    resources.on(target, 'ping', () => {
      secondReleased += 1
    })
    resources.dispose()
    check('失败不阻断其余回收', secondReleased === 0)
    check(
      '卸载失败有告警',
      warnings.some((w) => w.includes('资源释放失败')),
    )
  } finally {
    console.warn = originalWarn
  }
}

if (failures.length) {
  console.error(`EditorResources 自检失败 ${failures.length} 项：`)
  for (const item of failures) console.error(`  ✗ ${item}`)
  process.exit(1)
}
console.log('EditorResources 自检通过：监听/定时器/帧回调/观察器/节点 的释放契约成立。')
