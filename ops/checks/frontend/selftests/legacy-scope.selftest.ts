/** `legacy-scope` 的泄漏基线自检（bun 直接执行 TS，无需浏览器 / 测试框架）。`dispose()` 幂等，且**窗口结束后**注册的监听不被回收（这是刻意的窗口语义：外壳在视图并存期间新挂的监听必须存活）； */

const failures: string[] = []
const check = (name: string, ok: boolean, detail = '') => {
  if (!ok) failures.push(`${name}${detail ? `：${detail}` : ''}`)
}
const countsAreZero = (counts: Record<string, number>) => Object.values(counts).every((n) => n === 0)

// ── 最小 DOM 桩
type FakeNode = { parentNode: FakeElement | null }

class FakeElement {
  children: FakeNode[] = []
  style = {
    removeProperty() {},
  }
  classList = { remove() {} }
  append(...nodes: FakeNode[]) {
    for (const node of nodes) {
      node.parentNode = this
      this.children.push(node)
    }
  }
  appendChild<T extends FakeNode>(node: T): T {
    node.parentNode = this
    this.children.push(node)
    return node
  }
  removeChild(node: FakeNode) {
    this.children = this.children.filter((child) => child !== node)
    node.parentNode = null
    return node
  }
}

const fakeBody = new FakeElement()
const globalAny = globalThis as unknown as Record<string, unknown>
globalAny.document = {
  body: fakeBody,
  documentElement: new FakeElement(),
  addEventListener() {},
  removeEventListener() {},
  createElement: () => ({ parentNode: null }),
}

let observerDisconnects = 0
class FakeResizeObserver {
  disconnect() {
    observerDisconnects += 1
  }
  observe() {}
  unobserve() {}
}
globalAny.ResizeObserver = FakeResizeObserver

// `legacy-scope` 只登记「数字型」定时器 id（浏览器语义）。bun 的 `setInterval` 返回对象，因此这里换成返回递增数字的桩，才能在非浏览器环境里验证登记/回收。
let nextTimerId = 1
const liveTimers = new Set<number>()
globalAny.setInterval = () => {
  const id = nextTimerId++
  liveTimers.add(id)
  return id
}
globalAny.clearInterval = (id: number) => {
  liveTimers.delete(id)
}
globalAny.setTimeout = () => nextTimerId++
globalAny.clearTimeout = () => {}

const { createLegacyScope } = await import('../../../../homeos/frontend/src/studio/platform/legacy-scope')

// ── 1 + 2. 四类资源都被登记，dispose 后归零
{
  const scope = createLegacyScope('selftest-all')
  const node = { parentNode: null } as unknown as FakeNode

  scope.executeInLegacyScope(() => {
    globalAny.addEventListener = globalAny.addEventListener || (() => {})
    globalThis.addEventListener('resize', () => {})
    document.addEventListener('click', () => {})
    globalThis.setInterval(() => {}, 60_000)
    ;new (globalAny.ResizeObserver as new (cb: () => void) => { observe(el: unknown): void })(() => {}).observe(
      fakeBody,
    )
    fakeBody.append(node)
  })

  const during = scope.resourceCounts()
  check('监听被登记', during.listeners >= 2, `实际 ${during.listeners}`)
  check('定时器被登记', during.timers >= 1, `实际 ${during.timers}`)
  check('观察器被登记', during.observers >= 1, `实际 ${during.observers}`)
  check('body 节点被登记', during.bodyNodes >= 1, `实际 ${during.bodyNodes}`)

  scope.dispose()
  const after = scope.resourceCounts()
  check('dispose 后全部归零', countsAreZero(after), JSON.stringify(after))
  check('body 节点已摘除', node.parentNode !== (fakeBody as unknown as FakeElement))
  check('观察器已 disconnect', observerDisconnects >= 1, `实际 ${observerDisconnects}`)

  scope.dispose()
  check('dispose 幂等', countsAreZero(scope.resourceCounts()))
}

// ── 3. 窗口语义：窗口结束后注册的监听不被回收
{
  const scope = createLegacyScope('selftest-window')
  let hits = 0
  scope.executeInLegacyScope(() => {})
  // 引导体已返回，此刻注册的监听属「外壳并存期」，必须存活。
  globalThis.addEventListener('homeos-selftest-late', () => {
    hits += 1
  })
  scope.dispose()
  globalThis.dispatchEvent(new Event('homeos-selftest-late'))
  check('窗口后的监听不被回收', hits === 1, `命中 ${hits} 次`)
}

// ── 4.
{
  const warnings: string[] = []
  const originalWarn = console.warn
  const originalRemove = globalAny.removeEventListener
  console.warn = (...args: unknown[]) => {
    warnings.push(args.map(String).join(' '))
  }
  try {
    globalAny.removeEventListener = () => {
      throw new Error('boom')
    }
    const scope = createLegacyScope('selftest-failure')
    scope.executeInLegacyScope(() => {
      globalThis.addEventListener('homeos-selftest-broken', () => {})
      globalThis.setInterval(() => {}, 60_000)
    })
    scope.dispose()
    check('失败不阻断回收', scope.resourceCounts().timers === 0)
    check(
      '卸载失败有聚合告警',
      warnings.some((w) => w.includes('资源释放失败')),
      warnings.join(' | '),
    )
  } finally {
    globalAny.removeEventListener = originalRemove
    console.warn = originalWarn
  }
}

if (failures.length) {
  console.error(`legacy-scope 泄漏基线自检失败 ${failures.length} 项：`)
  for (const item of failures) console.error(`  ✗ ${item}`)
  process.exit(1)
}
console.log('legacy-scope 泄漏基线自检通过：登记 / 归零 / 窗口语义 / 失败不阻断 四类契约成立。')
