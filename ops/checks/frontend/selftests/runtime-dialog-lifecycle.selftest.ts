/** 运行时弹窗生命周期：栈式 Escape、同步 dispose、清理回调、inert 恢复、焦点陷阱与回焦。 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'

import {
  bindRuntimeDialogEscape,
  disposeRuntimeDialog,
  isTopRuntimeDialog,
  openRuntimeDialogCount,
  registerRuntimeDialogCleanup,
  showRuntimeDialog,
} from '../../../../homeos/frontend/src/studio/renderer/runtime-dialog-focus'

interface FakeEvent {
  type: string
  defaultPrevented: boolean
  prevented: boolean
  stopped: boolean
  target?: unknown
  preventDefault: () => void
  stopPropagation: () => void
  [key: string]: unknown
}

type ListenerRecord = {
  callback: (event: FakeEvent) => void
  capture: boolean
  once: boolean
}

class FakeEventTarget {
  listeners = new Map<string, ListenerRecord[]>()
  addEventListener(
    type: string,
    callback: (event: FakeEvent) => void,
    options?: boolean | { capture?: boolean; once?: boolean },
  ) {
    const capture = typeof options === 'boolean' ? options : Boolean(options?.capture)
    const once = typeof options === 'object' && options?.once === true
    const list = this.listeners.get(type) || []
    list.push({ callback, capture, once })
    this.listeners.set(type, list)
  }
  removeEventListener(type: string, callback: (event: FakeEvent) => void, options?: boolean | { capture?: boolean }) {
    const capture = typeof options === 'boolean' ? options : Boolean(options?.capture)
    const list = this.listeners.get(type) || []
    this.listeners.set(
      type,
      list.filter((entry) => entry.callback !== callback || entry.capture !== capture),
    )
  }
  dispatchEvent(event: FakeEvent) {
    event.target = this
    const listeners = [...(this.listeners.get(event.type) || [])]
    for (const entry of listeners) {
      if (entry.once) {
        const remaining = this.listeners.get(event.type) || []
        this.listeners.set(
          event.type,
          remaining.filter((candidate) => candidate !== entry),
        )
      }
      entry.callback(event)
    }
    return !event.defaultPrevented
  }
}

class FakeHTMLElement extends FakeEventTarget {
  isConnected = true
  inert = false
  hidden = false
  disabled = false
  offsetWidth = 24
  offsetHeight = 24
  attributes = new Map<string, string>()
  focusCount = 0
  ownerDocument: FakeDocument
  parentElement: FakeHTMLElement | null = null
  children: FakeHTMLElement[] = []
  classList = { contains: (_name: string) => false }
  inertAncestor = false
  closestOverride: ((selector: string) => FakeHTMLElement | null) | null = null
  constructor(ownerDocument?: FakeDocument) {
    super()
    this.ownerDocument = ownerDocument as FakeDocument
  }
  focus() {
    this.focusCount += 1
    this.ownerDocument.activeElement = this
  }
  setAttribute(name: string, value: string) {
    this.attributes.set(name, value)
  }
  getAttribute(name: string) {
    return this.attributes.get(name) ?? null
  }
  removeAttribute(name: string) {
    this.attributes.delete(name)
  }
  closest(selector: string): FakeHTMLElement | null {
    if (this.closestOverride) return this.closestOverride(selector)
    if (selector === '[inert]') return this.inertAncestor ? this : null
    if (selector === '[hidden]') return this.hidden ? this : null
    return null
  }
  contains(element: unknown) {
    return element === this
  }
  getClientRects() {
    return [{}]
  }
}

class FakeDocument extends FakeEventTarget {
  activeElement: FakeHTMLElement
  body: FakeHTMLElement
  defaultView: { getComputedStyle: () => { display: string; visibility: string } }
  constructor() {
    super()
    this.body = new FakeHTMLElement(this)
    this.body.isConnected = true
    this.activeElement = this.body
    this.defaultView = { getComputedStyle: () => ({ display: 'block', visibility: 'visible' }) }
  }
}

class FakeDialog extends FakeHTMLElement {
  open = false
  tabIndex = 0
  focusables: FakeHTMLElement[] = []
  parentElement = null
  layer: FakeHTMLElement | null = null
  constructor(ownerDocument: FakeDocument) {
    super(ownerDocument)
    this.ownerDocument = ownerDocument
  }
  closest(selector: string) {
    if (selector === '.hb-renderer-runtime-dialog-layer') return this.layer
    if (selector === '[inert]') return this.inertAncestor ? this : null
    return null
  }
  show() {
    this.open = true
  }
  close() {
    this.open = false
    this.dispatchEvent(createEvent('close'))
  }
  querySelectorAll() {
    return this.focusables
  }
}

function createEvent(type: string, extra: Record<string, unknown> = {}): FakeEvent {
  return {
    type,
    defaultPrevented: false,
    prevented: false,
    stopped: false,
    preventDefault() {
      this.prevented = true
      this.defaultPrevented = true
    },
    stopPropagation() {
      this.stopped = true
    },
    ...extra,
  }
}

;(globalThis as unknown as { HTMLElement: unknown }).HTMLElement = FakeHTMLElement

function createLayer(doc: FakeDocument) {
  const parent = new FakeHTMLElement(doc)
  const sibling = new FakeHTMLElement(doc)
  const layer = new FakeHTMLElement(doc)
  layer.classList = {
    contains: (name: string) => name === 'hb-renderer-runtime-dialog-layer',
  }
  layer.closestOverride = () => null
  parent.children = [sibling, layer]
  layer.parentElement = parent
  return { sibling, layer }
}

function createDialog(doc: FakeDocument, layer: FakeHTMLElement) {
  const dialog = new FakeDialog(doc)
  dialog.layer = layer
  return dialog as unknown as HTMLDialogElement & FakeDialog
}

// ── 1. 栈式 Escape：只关闭栈顶；同步释放清理回调、inert 与焦点
{
  const doc = new FakeDocument()
  const { sibling, layer } = createLayer(doc)
  const trigger = new FakeHTMLElement(doc)
  trigger.isConnected = true
  trigger.focus()
  assert.equal(doc.activeElement, trigger)

  const dialog1 = createDialog(doc, layer)
  const dialog2 = createDialog(doc, layer)
  const cleanupLog: string[] = []
  registerRuntimeDialogCleanup(dialog1, () => cleanupLog.push('d1-cleanup'))
  registerRuntimeDialogCleanup(dialog2, () => cleanupLog.push('d2-cleanup'))

  const dispose1 = showRuntimeDialog(dialog1)
  assert.equal(dialog1.open, true)
  assert.equal(openRuntimeDialogCount(), 1)
  assert.equal(isTopRuntimeDialog(dialog1), true)
  assert.equal(sibling.inert, true, '首个弹窗应隔离背景')
  assert.equal(doc.activeElement, dialog1)

  showRuntimeDialog(dialog2)
  assert.equal(openRuntimeDialogCount(), 2)
  assert.equal(isTopRuntimeDialog(dialog2), true)
  assert.equal(isTopRuntimeDialog(dialog1), false)
  assert.equal(dialog2.open, true)
  assert.equal(doc.activeElement, dialog2)

  const closeLog: string[] = []
  bindRuntimeDialogEscape(dialog1, () => {
    closeLog.push('d1-closed')
    disposeRuntimeDialog(dialog1)
  })
  bindRuntimeDialogEscape(dialog2, () => {
    closeLog.push('d2-closed')
    disposeRuntimeDialog(dialog2)
  })

  // 非栈顶弹窗不响应 Escape
  doc.dispatchEvent(createEvent('keydown', { key: 'Escape' }))
  assert.deepEqual(closeLog, ['d2-closed'], '一次 Escape 只应关闭栈顶弹窗')
  assert.equal(openRuntimeDialogCount(), 1)
  assert.equal(sibling.inert, true, '仍有弹窗在栈中时背景应保持 inert')
  assert.deepEqual(cleanupLog, ['d2-cleanup'])
  // 真实浏览器在关闭/移除栈顶弹窗后会把 activeElement 落回 body；这里模拟同状态以验证最终回焦。
  doc.activeElement = doc.body

  // 子控件已处理 Escape 时不再关闭弹窗
  doc.dispatchEvent(createEvent('keydown', { key: 'Escape' }))
  assert.deepEqual(cleanupLog, ['d2-cleanup', 'd1-cleanup'])
  assert.equal(openRuntimeDialogCount(), 0)
  assert.equal(sibling.inert, false, '栈空后应解除背景 inert')
  assert.equal(doc.activeElement, trigger, '关闭全部弹窗后焦点回到触发元素')

  // 幂等：同步 dispose 与 renderer 清理重复调用不会再次触发回调/改状态
  dispose1()
  disposeRuntimeDialog(dialog1)
  disposeRuntimeDialog(dialog2)
  assert.deepEqual(cleanupLog, ['d2-cleanup', 'd1-cleanup'])
  assert.equal(openRuntimeDialogCount(), 0)
}

// ── 2. 弹窗重复打开同一元素：旧记录同步释放，不会叠加栈记录或遗留清理
{
  const doc = new FakeDocument()
  const { sibling, layer } = createLayer(doc)
  const dialog = createDialog(doc, layer)
  const cleanup: string[] = []
  registerRuntimeDialogCleanup(dialog, () => cleanup.push('dialog'))

  showRuntimeDialog(dialog)
  const disposeReopen = showRuntimeDialog(dialog)
  assert.equal(openRuntimeDialogCount(), 1, '重复打开同一弹窗不应叠加栈记录')
  assert.deepEqual(cleanup, ['dialog'], '旧记录的同步清理应立即执行')
  assert.equal(sibling.inert, true)

  disposeReopen()
  disposeReopen()
  assert.equal(openRuntimeDialogCount(), 0)
  assert.equal(sibling.inert, false)
  assert.deepEqual(cleanup, ['dialog'], '同步释放幂等，清理只执行一次')
}

// ── 3. Tab 焦点陷阱：跳过 inert 祖先与隐藏节点，并在首尾循环
{
  const doc = new FakeDocument()
  const { layer } = createLayer(doc)
  const dialog = createDialog(doc, layer)
  const btn1 = new FakeHTMLElement(doc)
  const btn2 = new FakeHTMLElement(doc)
  const inertBtn = new FakeHTMLElement(doc)
  inertBtn.inertAncestor = true
  const hiddenBtn = new FakeHTMLElement(doc)
  hiddenBtn.hidden = true
  dialog.focusables = [inertBtn, btn1, hiddenBtn, btn2]
  showRuntimeDialog(dialog)

  // 根容器获得焦点时 Tab 落到第一个真正可聚焦按钮
  doc.dispatchEvent(createEvent('keydown', { key: 'Tab' }))
  assert.equal(doc.activeElement, btn1)
  assert.equal(inertBtn.focusCount, 0)
  assert.equal(hiddenBtn.focusCount, 0)

  // 最后一个按钮按 Tab 回到第一个
  btn2.focus()
  const tabEvent = createEvent('keydown', { key: 'Tab' })
  doc.dispatchEvent(tabEvent)
  assert.equal(tabEvent.prevented, true)
  assert.equal(doc.activeElement, btn1)

  // Shift+Tab 从第一个回到最后一个
  const shiftTabEvent = createEvent('keydown', { key: 'Tab', shiftKey: true })
  doc.dispatchEvent(shiftTabEvent)
  assert.equal(shiftTabEvent.prevented, true)
  assert.equal(doc.activeElement, btn2)

  disposeRuntimeDialog(dialog)
}

// ── 4. 2D 锚定弹窗外壳静态守卫：inert 祖先过滤、rAF 卸载取消与 aria-labelledby
{
  const root = path.resolve(import.meta.dirname, '../../../..')
  const shell = readFileSync(
    path.join(root, 'homeos/frontend/src/modules/entities/components/popups/AnchoredPopupShell.vue'),
    'utf8',
  )
  assert.match(shell, /ariaLabelledby/)
  assert.match(shell, /closest\('\[inert\]'\)/)
  assert.match(shell, /cancelAnimationFrame\(initialFocusFrame\)/)
}

// ── 5. 仅挂在 close 监听上的旧清理：同步 dispose 时立即执行一次
{
  const doc = new FakeDocument()
  const { layer } = createLayer(doc)
  const dialog = createDialog(doc, layer)
  const closeLog: string[] = []
  dialog.addEventListener('close', () => closeLog.push('close-cleanup'), { once: true })
  showRuntimeDialog(dialog)
  disposeRuntimeDialog(dialog)
  assert.deepEqual(closeLog, ['close-cleanup'], '同步 dispose 应立即触发 close 清理，不等原生异步 close 事件')
  // 真实 close() 随后再次派发原生 close 也不应重复执行一次性清理
  dialog.dispatchEvent(createEvent('close'))
  assert.deepEqual(closeLog, ['close-cleanup'])
}

console.log('runtime-dialog-lifecycle: 栈式 Escape / 同步 dispose / 焦点陷阱与回焦通过')
