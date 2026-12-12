/**
 * DOM 节点构造与「控件节点」类型：前端脚本建节点的唯一口径。
 *
 * 三者合成一个文件的原因：它们都只服务「命令式建 DOM」这一件事，加起来不到 80 行，
 * 分成 `dom-factory.ts` / `svg-factory.ts` / `dom-control.ts` 时，调用方要为一个
 * `createElement` 记住三个文件名。**注意**：本模块只管「建」，不碰样式与布局。
 */

/** SVG 命名空间常量（`createElementNS` 的必要参数）。 */
const SVG_NAMESPACE = 'http://www.w3.org/2000/svg'

/**
 * HTML 元素工厂：建节点 + 套 class / 文本。
 *
 * 重载是为了让调用方在 `tagName` 写死时拿到精确类型（`domElement(doc, 'dialog')`
 * 直接是 `HTMLDialogElement`），而变量 tagName 退回 `HTMLElement`。
 */
export function domElement<K extends keyof HTMLElementTagNameMap>(
  doc: Document,
  tagName: K,
  className?: string | null,
  text?: string | number | null,
): HTMLElementTagNameMap[K]
export function domElement(
  doc: Document,
  tagName: string,
  className?: string | null,
  text?: string | number | null,
): HTMLElement
export function domElement(
  doc: Document,
  tagName: string,
  className?: string | null,
  text?: string | number | null,
): HTMLElement {
  const element = doc.createElement(tagName)
  element.className = className ?? ''
  if (text != null) element.textContent = String(text)
  return element
}

/** `uiElement` 的属性袋：只收「建节点那一刻就确定」的静态属性。 */
export interface UiElementOptions {
  className?: string | null
  text?: string | number | null
  /** 可访问名（`aria-label`）。 */
  ariaLabel?: string | null
  /** 预览态禁用交互（`inert`）。 */
  inert?: boolean
  /** 其它静态属性；`undefined` / `null` 跳过，布尔值写成 `"true"` / `"false"`。 */
  attrs?: Record<string, string | number | boolean | null | undefined>
}

/**
 * 建节点并一次写完静态属性（class / 文本 / aria / inert / 其它属性）。
 *
 * 与 `domElement` 的分工：后者只管 class 与文本，是**最常用**的两项；本函数补齐
 * `aria-label` / `inert` / 任意属性 —— 面板渲染器里这三项经常与 class 同时出现，
 * 以前要三到五行赋值（还是逗号表达式），读起来像一堆副作用。
 *
 * 只设「建节点时确定」的静态值；事件绑定与后续动态读写仍留在调用方。
 */
export function uiElement<K extends keyof HTMLElementTagNameMap>(
  doc: Document,
  tagName: K,
  options: UiElementOptions = {},
): HTMLElementTagNameMap[K] {
  const element = doc.createElement(tagName)
  element.className = options.className ?? ''
  if (options.text != null) element.textContent = String(options.text)
  if (options.ariaLabel != null) element.setAttribute('aria-label', options.ariaLabel)
  if (options.inert) element.inert = true
  for (const [name, value] of Object.entries(options.attrs ?? {})) {
    if (value != null) element.setAttribute(name, String(value))
  }
  return element
}

/**
 * 建 `<button type="button">`。
 *
 * 面板里的按钮几乎都是「非提交按钮 + class + 可访问名」三件套；漏写 `type` 会让按钮在
 * 表单里变成提交按钮（历史上真出现过一次整页刷新）。这个工厂把 `type` 固定住。
 */
export function uiButton(
  doc: Document,
  options: UiElementOptions & { onClick?: (event: MouseEvent) => void } = {},
): HTMLButtonElement {
  const button = uiElement(doc, 'button', options)
  button.type = 'button'
  if (options.onClick) button.addEventListener('click', options.onClick)
  return button
}

/**
 * 创建 SVG 节点并可选挂到父节点。
 *
 * 签名对齐编辑器本地工厂：`(tagName, attributes, parent?)`。
 * 渲染注册表里的「父节点优先」变体仍留在 `registry/` 下。
 */
export function createSvgElement(
  tagName: string,
  attributes: Record<string, unknown> = {},
  parent?: Element | DocumentFragment | null,
  doc: Document = document,
): any {
  const element = doc.createElementNS(SVG_NAMESPACE, tagName)
  for (const [name, value] of Object.entries(attributes || {})) {
    element.setAttribute(name, String(value))
  }
  parent?.append(element)
  return element
}

/**
 * 页面脚本里的「控件节点」。
 *
 * 本仓库大量面板用命令式 DOM（不是 Vue 模板），拿到的是 `querySelector` 的
 * `HTMLElement`，但会直接读写 `value` / `checked` / `showModal` 这类只有具体控件
 * 子类才有的成员。用一个交叉类型收口，比在每处 `as HTMLInputElement` 更诚实：
 * 它明确「这里拿到的不一定真是那个控件」，从而要求调用方自己判空。
 */
export type DomControl = HTMLElement & {
  /** 表单控件的当前值（input / select / textarea）。 */
  value?: any
  /** 勾选状态。 */
  checked?: any
  disabled?: boolean
  /** 数值步长 / 上下限：控件拿到的是字符串还是数字都放行。 */
  step?: any
  min?: any
  max?: any
  type?: string
  name?: string
  maxLength?: number
  readOnly?: boolean
  /** <select> 追加选项。 */
  add?: (element: any, before?: any) => any
  /** <dialog> 打开状态与开关方法。 */
  open?: boolean
  showModal?: () => void
  close?: (returnValue?: string) => void
  /** 文件选择框的已选文件。 */
  files?: any
  /** select 的选项集合。 */
  options?: any
  selectedIndex?: number
  /** form 的具名控件集合。 */
  elements?: any
  /** 直接赋值的事件处理器：多处面板会 onclick?.() / onchange = ... 直接挂。 */
  onclick?: (...args: any[]) => any
  oninput?: (...args: any[]) => any
  onchange?: (...args: any[]) => any
}
