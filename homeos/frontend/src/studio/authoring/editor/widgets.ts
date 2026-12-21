import { editNumberText, numberEditValue, rememberNumberValue, steppedNumber } from '../app/edit-metrics'

import { domElement, uiButton } from '@/studio/shared/util/dom'
import { bindStepperPress } from '@/studio/shared/util/number-stepper'
/** 浮动菜单与视口边缘 / 触发器之间留的间距。 */
const FLOATING_MENU_EDGE = 8
const FLOATING_MENU_GAP = 4
/** 菜单不比触发器窄太多（选项文案普遍比触发器长），但也不要退化成一条细缝。 */
const FLOATING_MENU_MIN_WIDTH = 124
const FLOATING_MENU_MIN_HEIGHT = 80

/** 浮动菜单定位（`data-floating-menu` 的语义）。 */
function layoutFloatingMenu(trigger: HTMLElement, menu: HTMLElement): void {
  const triggerRect = trigger.getBoundingClientRect()
  const viewportWidth = window.innerWidth
  const viewportHeight = window.innerHeight

  menu.style.width = 'auto'
  menu.style.right = 'auto'
  menu.style.left = '0px'
  const contentWidth = menu.offsetWidth
  const maxWidth = Math.max(FLOATING_MENU_MIN_WIDTH, viewportWidth - FLOATING_MENU_EDGE * 2)
  const width = Math.round(Math.min(Math.max(triggerRect.width, FLOATING_MENU_MIN_WIDTH, contentWidth), maxWidth))
  menu.style.width = width + 'px'
  menu.style.left =
    Math.round(
      Math.min(
        Math.max(FLOATING_MENU_EDGE, triggerRect.left),
        Math.max(FLOATING_MENU_EDGE, viewportWidth - width - FLOATING_MENU_EDGE),
      ),
    ) + 'px'

  const spaceBelow = viewportHeight - triggerRect.bottom - FLOATING_MENU_GAP - FLOATING_MENU_EDGE
  const spaceAbove = triggerRect.top - FLOATING_MENU_GAP - FLOATING_MENU_EDGE
  // 内容装得下就按内容高度，装不下才比上下两侧哪边更宽裕。
  const contentHeight = menu.scrollHeight
  const openUp = spaceBelow < contentHeight && spaceAbove > spaceBelow && spaceAbove > FLOATING_MENU_MIN_HEIGHT
  const available = Math.max(FLOATING_MENU_MIN_HEIGHT, openUp ? spaceAbove : spaceBelow)
  menu.style.maxHeight = Math.round(Math.min(available, viewportHeight - FLOATING_MENU_EDGE * 2)) + 'px'
  const menuHeight = Math.min(menu.scrollHeight, available)
  const top = openUp ? triggerRect.top - FLOATING_MENU_GAP - menuHeight : triggerRect.bottom + FLOATING_MENU_GAP
  menu.style.top =
    Math.round(
      Math.min(
        Math.max(FLOATING_MENU_EDGE, top),
        Math.max(FLOATING_MENU_EDGE, viewportHeight - menuHeight - FLOATING_MENU_EDGE),
      ),
    ) + 'px'
}

const selectRecordsBySelect = new Map()
let openSelectRecord: any = null
function closeStudioSelect(recordToClose = openSelectRecord) {
  recordToClose &&
    (recordToClose.wrapper.classList.remove('open'),
    recordToClose.trigger.setAttribute('aria-expanded', 'false'),
    (recordToClose.menu.hidden = true),
    openSelectRecord === recordToClose && (openSelectRecord = null))
}
export function syncStudioSelect(selectElement: any) {
  const selectRecord = selectRecordsBySelect.get(selectElement)
  if (!selectRecord) return
  const selectedOptionElement =
    selectElement.selectedOptions?.[0] || selectElement.options[selectElement.selectedIndex] || selectElement.options[0]
  selectRecord.trigger.textContent = selectedOptionElement?.textContent || '请选择'
  selectRecord.trigger.disabled = selectElement.disabled
  selectRecord.trigger.setAttribute('aria-disabled', String(selectElement.disabled))
  selectRecord.menu.replaceChildren(
    ...[...selectElement.options].map((optionElement) => {
      const optionButton = document.createElement('button')
      return (
        (optionButton.type = 'button'),
        (optionButton.className = 'studio-select-option'),
        (optionButton.textContent = optionElement.textContent),
        (optionButton.dataset.value = optionElement.value),
        (optionButton.disabled = optionElement.disabled),
        optionButton.setAttribute('role', 'option'),
        optionButton.setAttribute('aria-selected', String(optionElement.value === selectElement.value)),
        optionButton.classList.toggle('selected', optionElement.value === selectElement.value),
        optionButton.addEventListener('click', (optionClickEvent) => {
          optionClickEvent.preventDefault(),
            optionClickEvent.stopPropagation(),
            !optionElement.disabled &&
              ((selectElement.value = optionElement.value),
              syncStudioSelect(selectElement),
              closeStudioSelect(selectRecord),
              selectElement.dispatchEvent(
                new Event('change', {
                  bubbles: true,
                }),
              ),
              selectRecord.trigger.focus())
        }),
        optionButton
      )
    }),
  )
  selectElement.disabled && closeStudioSelect(selectRecord)
}
export function enhanceStudioSelect(nativeSelectElement: any, options: { menuRoot?: HTMLElement | null } = {}) {
  if (!nativeSelectElement || selectRecordsBySelect.has(nativeSelectElement)) return
  // `<hb-choice>` 会自己把内部 `<select>` 换成本地富下拉（`.i3d-climate-picker`）。
  // 全局 `initializeStudioSelects()` 会扫到这个内部 select，再包一层 `.studio-select` 会出现
  // 两个并排 / 叠放的触发按钮和两份菜单（如 `#drawing-natural-phase`）。已有富下拉的 select 一律跳过。
  if (nativeSelectElement.closest?.('hb-choice, .i3d-climate-picker')) return
  const wrapperElement = document.createElement('div')
  wrapperElement.className = 'studio-select'
  nativeSelectElement.before(wrapperElement)
  wrapperElement.append(nativeSelectElement)
  nativeSelectElement.classList.add('studio-native-select')
  nativeSelectElement.tabIndex = -1
  nativeSelectElement.setAttribute('aria-hidden', 'true')
  const triggerButton = document.createElement('button')
  triggerButton.type = 'button'
  triggerButton.className = 'studio-select-trigger'
  triggerButton.setAttribute('aria-haspopup', 'listbox')
  triggerButton.setAttribute('aria-expanded', 'false')
  const menuElement = document.createElement('div')
  menuElement.className = 'studio-select-menu'
  menuElement.id = (nativeSelectElement.id || 'studio-select-' + (selectRecordsBySelect.size + 1)) + '-menu'
  menuElement.setAttribute('role', 'listbox')
  menuElement.hidden = true
  triggerButton.setAttribute('aria-controls', menuElement.id)
  wrapperElement.append(triggerButton)
  // `data-floating-menu` 的元素菜单挂到外部：它所在容器是 overflow:hidden 的，菜单留在里面会被裁掉。
  // 默认挂 body；模态 `<dialog>` 必须把 `menuRoot` 指向自身 —— 顶层（top layer）会盖住普通 body 子节点。
  const isFloatingMenu = nativeSelectElement.hasAttribute('data-floating-menu')
  const menuHome = isFloatingMenu ? (options.menuRoot ?? document.body) : null
  if (isFloatingMenu && menuHome) {
    menuElement.classList.add('studio-select-floating-menu')
    menuHome.append(menuElement)
  } else {
    wrapperElement.append(menuElement)
  }
  const selectComponent: {
    select: any
    wrapper: HTMLElement
    trigger: HTMLElement
    menu: HTMLElement
    menuHome: HTMLElement | null
    [key: string]: any
  } = {
    select: nativeSelectElement,
    wrapper: wrapperElement,
    trigger: triggerButton,
    menu: menuElement,
    menuHome,
  }
  selectRecordsBySelect.set(nativeSelectElement, selectComponent)
  triggerButton.addEventListener('click', (triggerClickEvent) => {
    if ((triggerClickEvent.preventDefault(), triggerClickEvent.stopPropagation(), !nativeSelectElement.disabled)) {
      if (openSelectRecord === selectComponent) {
        closeStudioSelect(selectComponent)
        return
      }
      closeStudioSelect(),
        syncStudioSelect(nativeSelectElement),
        wrapperElement.classList.add('open'),
        triggerButton.setAttribute('aria-expanded', 'true'),
        (menuElement.hidden = false),
        (openSelectRecord = selectComponent),
        // 浮动菜单要等 hidden=false 之后才有尺寸，定位必须放在这之后。
        menuElement.classList.contains('studio-select-floating-menu') && layoutFloatingMenu(triggerButton, menuElement)
    }
  })
  nativeSelectElement.addEventListener('change', () => syncStudioSelect(nativeSelectElement))
  selectComponent.observer = new MutationObserver(() => syncStudioSelect(nativeSelectElement))
  selectComponent.observer.observe(nativeSelectElement, {
    childList: true,
    subtree: true,
    attributes: true,
  })
  syncStudioSelect(nativeSelectElement)
}
function disposeStudioSelect(enhancedSelect: Element) {
  const boundSelectRecord = selectRecordsBySelect.get(enhancedSelect)
  if (!boundSelectRecord) return
  openSelectRecord === boundSelectRecord && closeStudioSelect(boundSelectRecord)
  boundSelectRecord.observer.disconnect()
  // 浮动菜单挂在外部宿主上，不随 wrapper / 面板一起消失：不显式移除就会每次 boot 漏一个。
  boundSelectRecord.menuHome && boundSelectRecord.menu.parentElement === boundSelectRecord.menuHome
    ? boundSelectRecord.menu.remove()
    : boundSelectRecord.menu.parentElement === document.body && boundSelectRecord.menu.remove()
  selectRecordsBySelect.delete(enhancedSelect)
}
export function disposeStudioSelects(rootElement: any) {
  for (const enhancedSelect of rootElement.querySelectorAll('select')) disposeStudioSelect(enhancedSelect)
}
/** 增强容器内的下拉框；返回的回收函数在容器已脱离文档后仍能释放登记表里的这批下拉框。 */
export function initializeStudioSelects(
  containerElement: any = document,
  options: { menuRoot?: HTMLElement | null } = {},
): () => void {
  const enhancedSelects: Element[] = [...containerElement.querySelectorAll('select')]
  for (const targetSelect of enhancedSelects) enhanceStudioSelect(targetSelect, options)
  const closeOnOutsidePointer = (pointerDownEvent: PointerEvent) => {
    const visibleSelectRecord = openSelectRecord
    if (!visibleSelectRecord) return
    const pointerTarget = pointerDownEvent.target
    /** 浮动菜单被挂到 `document.body`，**不在 wrapper 里**：只判断 wrapper 会把「点菜单项」当成外部点击 —— 菜单在 pointerdown 阶段就被 `hidden`，随后的 pointerup / click 落到body 上，选项的 click 处理器永远不执行，表现是「下拉能展开，点哪一项都没反应」。 */
    if (!(pointerTarget instanceof Node)) return
    if (visibleSelectRecord.wrapper.contains(pointerTarget) || visibleSelectRecord.menu.contains(pointerTarget)) return
    closeStudioSelect()
  }
  const closeOnEscape = (keyDownEvent: KeyboardEvent) => {
    if (keyDownEvent.key !== 'Escape' || !openSelectRecord) return
    keyDownEvent.preventDefault()
    keyDownEvent.stopPropagation()
    const openTriggerButton = openSelectRecord.trigger
    closeStudioSelect()
    openTriggerButton.focus()
  }
  /** 视口变了就按新触发器位置重排浮动菜单（菜单在 body 上，不会跟着布局自己动）。 */
  const relayoutFloatingMenu = () => {
    const visibleSelectRecord = openSelectRecord
    visibleSelectRecord?.menu.classList.contains('studio-select-floating-menu') &&
      layoutFloatingMenu(visibleSelectRecord.trigger, visibleSelectRecord.menu)
  }
  const ownerWindow = (containerElement as Document).defaultView ?? window
  containerElement.addEventListener('pointerdown', closeOnOutsidePointer)
  containerElement.addEventListener('keydown', closeOnEscape)
  ownerWindow.addEventListener('resize', relayoutFloatingMenu)
  return () => {
    containerElement.removeEventListener('pointerdown', closeOnOutsidePointer)
    containerElement.removeEventListener('keydown', closeOnEscape)
    ownerWindow.removeEventListener('resize', relayoutFloatingMenu)
    for (const enhancedSelect of enhancedSelects) disposeStudioSelect(enhancedSelect)
  }
}
function syncStepperButtons(numberInputElement: any, stepperButtons: any) {
  const isInputDisabled = numberInputElement.disabled || numberInputElement.readOnly
  for (const stepperButton of stepperButtons) stepperButton.disabled = isInputDisabled
  numberInputElement.closest('.number-stepper')?.classList.toggle('is-disabled', isInputDisabled)
}
function enhanceNumberInput(numberInput: any) {
  // 编辑器属性面板的数字输入由 `.inspector-number-control` 自带步进器；跨页切换时
  // 旧页面的增强逻辑可能还没收尾，这里再包一层 `.number-stepper` 会出现上下两套箭头。
  if (!numberInput || numberInput.closest('.number-stepper, .inspector-number-control, .plan2-range-editor')) return
  const stepperElement = document.createElement('span')
  stepperElement.className = 'number-stepper'
  numberInput.before(stepperElement)
  stepperElement.append(numberInput)
  const buttonGroupElement = domElement(document, 'span', 'number-stepper-buttons')
  const stepperButtonConfigs = [
    {
      direction: 'up',
      label: '增加数值',
    },
    {
      direction: 'down',
      label: '减小数值',
    },
  ].map(({ direction: stepDirection, label: stepLabel }) => {
    const stepButton = uiButton(document, {
      className: 'number-stepper-button number-stepper-' + stepDirection,
      ariaLabel: stepLabel,
    })
    stepButton.title = stepLabel
    // 自己做算术而不是 stepUp()/stepDown()：原生实现在「输入框被清空」「值越界」「step 非法」时会抛异常，之前直接 return false，用户点 ± 完全没反应。空值以 min（无 min 时 0）起算，结果夹在 [min, max] 内再格式化回输入框。
    const performStep = () => {
      if (numberInput.disabled || numberInput.readOnly) return false
      const previousInputValue = numberInput.value
      try {
        const minimumValue = numberInput.min === '' ? -Infinity : Number(numberInput.min),
          maximumValue = numberInput.max === '' ? Infinity : Number(numberInput.max),
          currentValue =
            numberInput.value === ''
              ? Number.isFinite(minimumValue)
                ? minimumValue
                : 0
              : numberEditValue(numberInput),
          nextValue = steppedNumber(
            currentValue,
            Number(numberInput.step) || 1,
            stepDirection === 'up' ? 1 : -1,
            minimumValue,
            maximumValue,
          )
        if (nextValue === null) return false
        numberInput.value = editNumberText(nextValue)
        rememberNumberValue(numberInput, nextValue)
      } catch {
        return false
      }
      return numberInput.value === previousInputValue
        ? false
        : (numberInput.dispatchEvent(
            new Event('input', {
              bubbles: true,
            }),
          ),
          true)
    }
    bindStepperPress(stepButton, numberInput, performStep)
    buttonGroupElement.append(stepButton)
    return stepButton
  })
  stepperElement.append(buttonGroupElement)
  const buttonStateObserver = new MutationObserver(() => syncStepperButtons(numberInput, stepperButtonConfigs))
  buttonStateObserver.observe(numberInput, {
    attributes: true,
    attributeFilter: ['disabled', 'readonly'],
  })
  numberInputObservers.set(numberInput, buttonStateObserver)
  syncStepperButtons(numberInput, stepperButtonConfigs)
}

/** 每个被增强输入框上的禁用状态观察器；卸载时必须断开，否则游离节点仍被浏览器持有。 */
const numberInputObservers = new WeakMap<Element, MutationObserver>()

/** 扫描并增强容器内的数字输入框； */
export function initializeNumberInputs(searchRootElement: ParentNode = document) {
  for (const targetNumberInput of searchRootElement.querySelectorAll('input[type="number"]'))
    enhanceNumberInput(targetNumberInput)
}

/** 断开给定容器（默认整页）内所有数字步进器的观察器；编辑器卸载时调用。 */
export function disposeNumberInputs(searchRootElement: ParentNode = document) {
  const inputs: Element[] = []
  if (searchRootElement instanceof Element && searchRootElement.matches('input[type="number"]')) {
    inputs.push(searchRootElement)
  }
  inputs.push(...searchRootElement.querySelectorAll('input[type="number"]'))
  for (const input of inputs) {
    const observer = numberInputObservers.get(input)
    if (!observer) continue
    observer.disconnect()
    numberInputObservers.delete(input)
  }
}
