/**
 * 装饰素材库绑定生命周期的自检（bun 直接执行 TS，用最小 DOM 桩）。
 *
 * 钉住的缺陷（2026-12-11 发现）：
 * - `bindPanelOnce` 用模块级 `panelState.bound` 守「只绑一次」，但该状态**从不复位**。
 *   `#decoration-library` 位于 `StudioView.vue`，进出路由会重建元素 —— 二次进入时
 *   `bound` 仍是 true，新面板拿不到任何点击/拖拽处理；
 * - 同时它注册的两条 `document` 监听发生在「用户点分类页签」时，位于引导窗口之外，
 *   `legacy-scope` 的接管抓不到，于是旧监听连带旧 `runtime` / `panel` 一起泄漏。
 *
 * 断言：`disposeDecorationLibrary()` 之后 (a) 两条 document 监听不再触发、
 * (b) 再次绑定会重新挂上（`bound` 已复位）。
 *
 * 运行：`bun ops/checks/frontend/decoration-library-binding.selftest.ts`
 */

const failures: string[] = []
const check = (name: string, ok: boolean, detail = '') => {
  if (!ok) failures.push(`${name}${detail ? `：${detail}` : ''}`)
}

// ── 最小 DOM 桩：只覆盖 decoration-library 用到的部分 ──────────────────
type Listener = { type: string; fn: (event: unknown) => void; signal?: AbortSignal }

class FakeDocument {
  listeners: Listener[] = []
  addEventListener(type: string, fn: (event: unknown) => void, options?: { signal?: AbortSignal }) {
    const entry: Listener = { type, fn, signal: options?.signal }
    this.listeners.push(entry)
    options?.signal?.addEventListener('abort', () => {
      this.listeners = this.listeners.filter((item) => item !== entry)
    })
  }
  removeEventListener(type: string, fn: (event: unknown) => void) {
    this.listeners = this.listeners.filter((item) => !(item.type === type && item.fn === fn))
  }
  dispatch(type: string, event: unknown) {
    for (const entry of [...this.listeners]) if (entry.type === type) entry.fn(event)
  }
  getElementById() {
    return null
  }
  querySelector() {
    return null
  }
  querySelectorAll() {
    return []
  }
  createElement() {
    return { setAttribute() {}, append() {}, style: {}, classList: { add() {}, remove() {} }, addEventListener() {} }
  }
}

const fakeDocument = new FakeDocument()
const globalAny = globalThis as unknown as Record<string, unknown>
globalAny.document = fakeDocument
globalAny.window = globalThis
// 依赖链会带进 axios：它在模块求值期读 `window.location.href`，非浏览器环境要补桩。
globalAny.location = { href: 'http://localhost/', origin: 'http://localhost' }

const { disposeDecorationLibrary, refreshDecorationLibrary } = await import(
  '../../../homeos/frontend/src/studio/authoring/editor-ui/decoration-library'
)

// `refreshDecorationLibrary` 会先取 `#decoration-library` 面板；桩里返回 null 会直接退出，
// 所以给它一个可用的假面板（含状态行等子节点），让 `bindPanelOnce` 真正跑到注册那一步。
const fakeElement = () => ({
  hidden: false,
  dataset: {} as Record<string, string>,
  textContent: '',
  style: {} as Record<string, string>,
  classList: { add() {}, remove() {}, toggle() {} },
  setAttribute() {},
  removeAttribute() {},
  addEventListener() {},
  append() {},
  replaceChildren() {},
  querySelector: () => fakeElement(),
  querySelectorAll: () => [],
})
const fakePanel = fakeElement()
fakeDocument.getElementById = (id: string) => (id === 'decoration-library' ? fakePanel : null)

const fakeRuntime = { appCtx: {}, assetGridElement: {} } as unknown as Parameters<typeof refreshDecorationLibrary>[0]

// ── 1. 首次绑定会注册 document 监听 ───────────────────────────────────
await refreshDecorationLibrary(fakeRuntime)
const afterFirst = fakeDocument.listeners.length
check('首次绑定注册了 document 监听', afterFirst >= 1, `实际 ${afterFirst}`)

// ── 2. dispose 之后监听被解除（不泄漏） ───────────────────────────────
disposeDecorationLibrary()
check('dispose 后 document 监听已解除', fakeDocument.listeners.length === 0, `残留 ${fakeDocument.listeners.length}`)

// ── 3. 再次绑定能重新挂上（bound 已复位，这是原缺陷的核心） ───────────
await refreshDecorationLibrary(fakeRuntime)
check('二次绑定会重新注册', fakeDocument.listeners.length >= 1, `实际 ${fakeDocument.listeners.length}`)

// ── 4. 未 dispose 时不会重复绑定（幂等守卫生效） ──────────────────────
const beforeRepeat = fakeDocument.listeners.length
await refreshDecorationLibrary(fakeRuntime)
check(
  '未 dispose 时不重复注册',
  fakeDocument.listeners.length === beforeRepeat,
  `实际 ${fakeDocument.listeners.length}`,
)

disposeDecorationLibrary()

if (failures.length) {
  console.error(`装饰素材库绑定自检失败 ${failures.length} 项：`)
  for (const item of failures) console.error(`  ✗ ${item}`)
  process.exit(1)
}
console.log('装饰素材库绑定自检通过：注册 / dispose 解除 / 二次重绑 / 幂等 四类契约成立。')
