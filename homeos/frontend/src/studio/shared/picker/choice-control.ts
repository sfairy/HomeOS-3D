/**
 * 共用下拉控件 `<hb-choice>`（对应上游 0.9.2 的 `static/choice-control.js`）。
 *
 * 上游把「原生 `<select>` 换成可主题化的富下拉」抽成了一个 form-associated 自定义元素，
 * 并挂到 3d-studio / index / display 三个页面的 `<head>`。本仓库已经有等价能力：
 * `shared/util/select-picker.ts` 的 `enhancePopupSelects()`（浮层定位、键盘、type-ahead、
 * 缩放补偿都在 `editor-floating-layout` 里）。
 *
 * 所以这里不重写第二套开合/焦点逻辑，只做两件事：
 * 1. `enhanceChoiceControls(host)` —— 给容器里所有原生 `<select>` 套上富下拉；
 * 2. `defineChoiceControl()` —— 注册 `hb-choice`：把它当成 `<select>` 的声明式外壳，
 *    内部渲染原生 `<select>` 后走同一套增强。
 *
 * 为什么保留原生 `<select>` 作为数据源：`ElementInternals.setFormValue` 在部分
 * WebView（墙屏、旧版 iOS）不可用，而 `<select>` 天然参与表单与无障碍树；把富下拉
 * 只当视觉层，行为契约与原实现一致。
 */
import { enhancePopupSelects } from '../util/select-picker'
import './choice-control.css'

/** 自定义元素标签名（与上游一致，便于将来对齐 DOM 契约）。 */
export const CHOICE_TAG = 'hb-choice'

type EnhanceResult = ReturnType<typeof enhancePopupSelects>

/** 已经增强过的容器，避免重复挂监听与重复包裹。 */
const enhancedHosts = new WeakMap<Element, EnhanceResult>()

/**
 * 给 `host` 里所有 `<select>`（含 `hb-choice` 内部那个）套上富下拉。
 *
 * 幂等：同一个容器重复调用只返回同一份增强器；容器重建后需要重新调用（与
 * `enhancePopupSelects` 的 `sync()` 语义一致）。
 */
export function enhanceChoiceControls(host: Element | null | undefined): EnhanceResult | null {
  if (!host) return null
  const existing = enhancedHosts.get(host)
  if (existing) {
    existing.sync()
    return existing
  }
  const enhancer = enhancePopupSelects(host)
  enhancedHosts.set(host, enhancer)
  enhancer.sync()
  return enhancer
}

/** 兼容上游调用形状：容器里出现新 `<select>` 时重扫。 */
export function syncChoiceControls(host: Element | null | undefined): void {
  enhancedHosts.get(host as Element)?.sync()
}

/** 容器卸载时拆掉富下拉，把原生 `<select>` 放回原位。 */
export function disposeChoiceControls(host: Element | null | undefined): void {
  if (!host) return
  const enhancer = enhancedHosts.get(host)
  if (!enhancer) return
  enhancedHosts.delete(host)
  enhancer.dispose()
}

type ChoiceElement = HTMLElement & {
  select: HTMLSelectElement | null
  syncOptions: () => void
}

/**
 * `hb-choice` 的实现。
 *
 * 用法（与原生 `<select>` 同构）：
 * ```html
 * <hb-choice name="theme" aria-label="材质主题">
 *   <option value="default">深蓝静境</option>
 * </hb-choice>
 * ```
 *
 * 升级后：把 light DOM 里的 `<option>` / `<optgroup>` 搬进内部 `<select>`，
 * 对外仍以 `change` / `input` 事件与 `value` 属性通信。
 */
class HbChoiceElement extends HTMLElement implements ChoiceElement {
  static observedAttributes = ['disabled', 'value', 'name', 'aria-label']

  select: HTMLSelectElement | null = null

  private enhancer: EnhanceResult | null = null

  private lateOptionObserver: MutationObserver | null = null

  connectedCallback(): void {
    if (!this.select) {
      const doc = this.ownerDocument
      const select = doc.createElement('select')
      // 把声明式属性透到 select 上，原生表单与无障碍树才认得。
      for (const attr of ['name', 'disabled', 'required', 'aria-label', 'id']) {
        if (this.hasAttribute(attr)) select.setAttribute(attr, this.getAttribute(attr) as string)
      }
      if (this.hasAttribute('multiple')) select.multiple = true
      // 已声明的选项搬进 select；保留 optgroup 结构。
      for (const node of [...this.children]) {
        if (node.tagName === 'OPTION' || node.tagName === 'OPTGROUP') select.append(node)
      }
      // 内部 select 走 light DOM，富下拉的锚点就是它本身，浮层定位与原生选择器一致。
      this.append(select)
      this.select = select
      select.addEventListener('change', () => {
        this.dispatchEvent(new (doc.defaultView?.Event || Event)('change', { bubbles: true }))
      })
      /**
       * 选项是**异步补进来**的场景（主题库拉回来才 append）必须也能 work。
       *
       * 调用方拿到的仍是这个宿主元素，`append(option)` 落在 light DOM 上；
       * 不搬进内部 `<select>` 的话，选项永远不显示。观察 childList 把后到的
       * `option` / `optgroup` 就地搬过去，并同步一次富下拉。
       */
      this.lateOptionObserver = new (doc.defaultView?.MutationObserver || MutationObserver)((records) => {
        let moved = false
        for (const record of records)
          for (const node of [...record.addedNodes]) {
            if (node === select) continue
            const tag = (node as Element).tagName
            if (tag === 'OPTION' || tag === 'OPTGROUP') select.append(node), (moved = true)
          }
        moved && this.enhancer?.sync()
      })
      this.lateOptionObserver.observe(this, { childList: true })
    }
    this.enhancer = enhanceChoiceControls(this)
  }

  disconnectedCallback(): void {
    this.lateOptionObserver?.disconnect()
    this.lateOptionObserver = null
    this.enhancer?.dispose()
    this.enhancer = null
  }

  attributeChangedCallback(name: string, _oldValue: string | null, newValue: string | null): void {
    const select = this.select
    if (!select) return
    if (name === 'value') {
      if (newValue !== null) select.value = newValue
      return
    }
    if (newValue === null) select.removeAttribute(name)
    else if (name === 'disabled') select.disabled = true
    else select.setAttribute(name, newValue)
    this.enhancer?.sync()
  }

  get value(): string {
    return this.select?.value ?? ''
  }

  set value(next: string) {
    if (!this.select) return
    this.select.value = next
    this.enhancer?.sync()
  }

  get disabled(): boolean {
    return this.select?.disabled ?? this.hasAttribute('disabled')
  }

  set disabled(next: boolean) {
    if (this.select) this.select.disabled = next
    else this.toggleAttribute('disabled', next)
  }

  /** 选项被外部改写后手动同步（等价于原生 `select.options` 重建）。 */
  syncOptions(): void {
    this.enhancer?.sync()
  }
}

let defined = false

/**
 * 注册 `hb-choice`。必须在 `DOMContentLoaded` 之前（或模块加载时）调用一次；
 * 多次调用安全。
 */
export function defineChoiceControl(): void {
  if (defined) return
  const registry = globalThis.customElements
  if (!registry || registry.get(CHOICE_TAG)) {
    defined = true
    return
  }
  registry.define(CHOICE_TAG, HbChoiceElement)
  defined = true
}
