/**
 * 编辑器壳层控制：视口适配、组件对话框缩放、检查器同步入口、请求封装、错误对话框与菜单收起。
 */
import { EditorContext } from '../canvas/editor-context'
import { clampNumber } from '../editor'
import { clearEditorCanvasWelcome } from '../canvas/welcome'
import { formatLastSeen as formatLastSeenCore } from '../editor-tools'
import { hexToRgbOrBlack as hexToRgb2 } from '@/kernel/ui/color'
import { hsvToRgb255 } from '../editor'
import { normalizedHexColor } from '../editor'
import { requestJson as requestJsonCore } from '../editor-tools'
import { rgbToHex } from '../editor'
import { rgbToHsv } from '../editor'
import { syncAirConditionerInspector as syncAirConditionerInspectorExternal } from '../inspectors/home/air-conditioner-inspector'
import { syncIconButtonInspector as syncIconButtonInspectorExternal } from '../inspectors/home/icon-button-inspector'
import { syncLineChartInspector as syncLineChartInspectorExternal } from '../inspectors/home/line-chart-inspector'
import { syncNavigationInspector as syncNavigationInspectorExternal } from '../inspectors/home/navigation-inspector'

export interface ShellControlsDeps {
  editorCtx: EditorContext
  /** 当前打开的情景弹窗编辑器（未打开时为空）。 */
  scenePopupEditor?: { refresh?: () => void } | null
  COMPONENT_DIALOG_DESIGN_HEIGHT: any
  COMPONENT_DIALOG_DESIGN_WIDTH: any
  COMPONENT_DIALOG_SCALE_MULTIPLIER: any
  EDITOR_DESIGN_WIDTH: any
  airConditionerInspectorContext: any
  closeDropdownMenu: (...args: any[]) => any
  colorPickerBoundInputById: any
  coverKindDraftDocument: any
  displayDeviceCountElement: any
  editorCanvasElement: any
  editorHeaderElement: any
  editorShellElement: any
  errorDialogCloseButtonElement: any
  errorDialogMessageElement: any
  closeProjectMenu: (...args: any[]) => any
  globalColorPickerBlueInputElement: any
  globalColorPickerElement: any
  globalColorPickerGreenInputElement: any
  globalColorPickerHexTextInputElement: any
  globalColorPickerHueRangeInputElement: any
  globalColorPickerMarkerElement: any
  globalColorPickerRedInputElement: any
  globalColorPickerSwatchElement: any
  iconButtonInspectorContext: any
  lineChartInspectorContext: any
  navigationInspectorContext: any
  numberStepperDeps: any
  openEntityPicker: (...args: any[]) => any
  pageActionsButtonElement: any
  pageActionsMenuElement: any
  pageNewElement: any
  popupActionsButtonElement: any
  popupActionsMenuElement: any
  popupNewElement: any
  positionTitleButtonIconMenu: any
  projectActionsButtonElement: any
  projectActionsMenuElement: any
  renderWorkspaceResolution: any
  requestJsonDeps: any
  openColorPickerForInput: any
  setWorkspaceHasProject: (...args: any[]) => any
  unbindDisplayDeviceError: any
  value: (...args: any[]) => any
}

export function refreshEditorViewportFit(deps: ShellControlsDeps) {
  document.documentElement.classList.remove('editor-viewport-fit')
  document.documentElement.style.removeProperty('--editor-layout-height')
  document.documentElement.style.setProperty('--editor-viewport-scale', '1')
  void deps.EDITOR_DESIGN_WIDTH
  void deps.editorHeaderElement
  void deps.editorShellElement
}

export function refreshComponentDialogScale(deps: ShellControlsDeps) {
  const componentDialogElement = document.getElementById('component-template-dialog') as HTMLDialogElement | null
  if (!componentDialogElement?.open || window.innerWidth <= 1180) return
  const designedScale =
      deps.COMPONENT_DIALOG_SCALE_MULTIPLIER *
      Math.min(
        window.innerWidth / deps.COMPONENT_DIALOG_DESIGN_WIDTH,
        window.innerHeight / deps.COMPONENT_DIALOG_DESIGN_HEIGHT,
      ),
    componentDialogScale = Math.min(
      designedScale,
      (window.innerWidth * 0.9) / componentDialogElement.offsetWidth,
      (window.innerHeight * 0.9) / componentDialogElement.offsetHeight,
    )
  document.documentElement.style.setProperty('--component-template-dialog-scale', String(componentDialogScale))
}

export function syncIconButtonInspector(deps: ShellControlsDeps, iconButtonComponent: any) {
  syncIconButtonInspectorExternal(deps.iconButtonInspectorContext, iconButtonComponent)
}

export function syncNavigationInspector(deps: ShellControlsDeps, navigationComponent: any) {
  syncNavigationInspectorExternal(deps.navigationInspectorContext, navigationComponent)
  // 选中的控件变了就重画情景弹窗编辑器；控件不再开弹窗则自动关闭。
  deps.scenePopupEditor?.refresh?.()
}

export function syncLineChartInspector(deps: ShellControlsDeps, lineChartComponent: any) {
  syncLineChartInspectorExternal(deps.lineChartInspectorContext, lineChartComponent)
}

export function syncAirConditionerInspector(deps: ShellControlsDeps, airConditionerComponent: any) {
  syncAirConditionerInspectorExternal(deps.airConditionerInspectorContext, airConditionerComponent)
}

export function requestJson(deps: ShellControlsDeps, requestPath: any, requestOptions: Record<string, any> = {}) {
  return requestJsonCore(deps.requestJsonDeps(), requestPath, requestOptions)
}

export function formatLastSeen(deps: ShellControlsDeps, lastSeenTimestamp: Document | HTMLElement = document) {
  return formatLastSeenCore(deps.numberStepperDeps(), lastSeenTimestamp)
}

export function setSettingsMessage(_deps: ShellControlsDeps, messageElement: any, messageText: any, toneClass = '') {
  ;(messageElement.hidden = !messageText),
    (messageElement.textContent = messageText),
    (messageElement.className = ('settings-message ' + toneClass).trim())
}

export function handleOperationError(deps: ShellControlsDeps, operationError: any) {
  window.HomeOSLog?.error!(operationError, {
    projectId: deps.editorCtx.activeProject?.projectId || '',
    componentId: deps.editorCtx.selectedComponentId || '',
    phase: 'editor-operation',
  }),
    (deps.errorDialogMessageElement.textContent = operationError?.message || '操作失败。'),
    deps.errorDialogCloseButtonElement.open || deps.errorDialogCloseButtonElement.showModal()
}

export function closeProjectMenu(deps: ShellControlsDeps) {
  ;(deps.projectActionsMenuElement.hidden = true),
    deps.projectActionsButtonElement.setAttribute('aria-expanded', 'false')
}

export function value(deps: ShellControlsDeps) {
  ;(deps.pageActionsMenuElement.hidden = true), deps.pageActionsButtonElement.setAttribute('aria-expanded', 'false')
}

export function hidePopupActionsMenu(deps: ShellControlsDeps) {
  ;(deps.popupActionsMenuElement.hidden = true),
    deps.popupActionsButtonElement.setAttribute('aria-expanded', 'false'),
    (deps.editorCtx.moduleDialogPopupId = null)
}

export function closeCustomSelect(deps: ShellControlsDeps, selectState = deps.editorCtx.openCustomSelect) {
  selectState &&
    ((selectState.menu.hidden = true),
    selectState.button.setAttribute('aria-expanded', 'false'),
    deps.editorCtx.openCustomSelect === selectState && (deps.editorCtx.openCustomSelect = null))
}

export function positionCustomSelectMenu(_deps: ShellControlsDeps, selectState: any) {
  if (selectState.menu.hidden) return
  const boundingClientRect = selectState.button.getBoundingClientRect(),
    hoverScrollStateByRow = Math.max(80, Math.min(320, window.innerHeight - 16))
  ;(selectState.menu.style.width = boundingClientRect.width + 'px'),
    (selectState.menu.style.maxHeight = hoverScrollStateByRow + 'px')
  const iconVisibilityVirtualEntities = Math.min(selectState.menu.scrollHeight, hoverScrollStateByRow),
    loadIconButtonEffectIconOptions = Math.max(
      8,
      Math.min(window.innerWidth - boundingClientRect.width - 8, boundingClientRect.left),
    ),
    loadIconButtonIconOptions = boundingClientRect.bottom + 4,
    loadLightStatisticsIconOptions =
      loadIconButtonIconOptions + iconVisibilityVirtualEntities <= window.innerHeight - 8
        ? loadIconButtonIconOptions
        : Math.max(8, boundingClientRect.top - iconVisibilityVirtualEntities - 4)
  ;(selectState.menu.style.left = loadIconButtonEffectIconOptions + 'px'),
    (selectState.menu.style.top = loadLightStatisticsIconOptions + 'px')
}

export function selectableEntities(
  deps: ShellControlsDeps,
  setLightStatisticsMessage: Document | HTMLElement = document,
) {
  setLightStatisticsMessage instanceof HTMLSelectElement && deps.positionTitleButtonIconMenu(setLightStatisticsMessage),
    setLightStatisticsMessage
      .querySelectorAll?.('select')
      .forEach((setPickerButtonLabel) => deps.positionTitleButtonIconMenu(setPickerButtonLabel))
}

export function openEntityPicker(
  deps: ShellControlsDeps,
  openIconPicker: any,
  openLightStatisticsEntityPicker = false,
) {
  const closeColorPicker = normalizedHexColor(openIconPicker)
  if (!closeColorPicker || !deps.editorCtx.activeColorInputElement) return
  const commitColorPickerFromRgb = hexToRgb2(closeColorPicker),
    commitColorPickerHsv = rgbToHsv(commitColorPickerFromRgb)
  ;(deps.editorCtx.colorPickerHue =
    commitColorPickerHsv.s > 0 ? commitColorPickerHsv.h : deps.editorCtx.colorPickerHue),
    (deps.editorCtx.colorPickerSaturation = commitColorPickerHsv.s),
    (deps.editorCtx.colorPickerBrightness = commitColorPickerHsv.v),
    deps.globalColorPickerElement.style.setProperty(
      '--picker-hue',
      'hsl(' + deps.editorCtx.colorPickerHue + ' 100% 50%)',
    ),
    deps.globalColorPickerElement.style.setProperty('--picker-color', closeColorPicker),
    (deps.globalColorPickerMarkerElement.style.left = deps.editorCtx.colorPickerSaturation * 100 + '%'),
    (deps.globalColorPickerMarkerElement.style.top = (1 - deps.editorCtx.colorPickerBrightness) * 100 + '%'),
    (deps.globalColorPickerHueRangeInputElement.value = String(Math.round(deps.editorCtx.colorPickerHue))),
    document.activeElement !== deps.globalColorPickerHexTextInputElement &&
      (deps.globalColorPickerHexTextInputElement.value = closeColorPicker.toUpperCase()),
    (deps.globalColorPickerRedInputElement.value = String(Math.round(commitColorPickerFromRgb.r))),
    (deps.globalColorPickerGreenInputElement.value = String(Math.round(commitColorPickerFromRgb.g))),
    (deps.globalColorPickerBlueInputElement.value = String(Math.round(commitColorPickerFromRgb.b))),
    (deps.globalColorPickerSwatchElement.style.background = closeColorPicker),
    deps.editorCtx.activeColorInputElement.value !== closeColorPicker &&
      ((deps.editorCtx.activeColorInputElement.value = closeColorPicker),
      openLightStatisticsEntityPicker &&
        deps.editorCtx.activeColorInputElement.dispatchEvent(
          new Event('input', {
            bubbles: true,
          }),
        ))
}

export function closeAllDropdownMenus(deps: ShellControlsDeps) {
  const enhanceColorInputsIn = hsvToRgb255(
    deps.editorCtx.colorPickerHue,
    deps.editorCtx.colorPickerSaturation,
    deps.editorCtx.colorPickerBrightness,
  )
  deps.openEntityPicker(rgbToHex(enhanceColorInputsIn.r, enhanceColorInputsIn.g, enhanceColorInputsIn.b), true)
}

export function closeDropdownMenu(deps: ShellControlsDeps) {
  if (deps.globalColorPickerElement.hidden || !deps.editorCtx.activeColorInputElement) return
  const positionColorPicker = deps.editorCtx.activeColorInputElement.getBoundingClientRect(),
    syncColorPickerFromHex = deps.globalColorPickerElement.getBoundingClientRect(),
    num = 9,
    viewportRightMarginPx = 8,
    enhanceNativeSelectsIn = positionColorPicker.left - syncColorPickerFromHex.width - num,
    enhanceNumberInputsIn =
      enhanceNativeSelectsIn >= viewportRightMarginPx
        ? enhanceNativeSelectsIn
        : Math.min(
            window.innerWidth - syncColorPickerFromHex.width - viewportRightMarginPx,
            positionColorPicker.right + num,
          ),
    syncOpenColorPicker = clampNumber(
      positionColorPicker.top,
      viewportRightMarginPx,
      Math.max(viewportRightMarginPx, window.innerHeight - syncColorPickerFromHex.height - viewportRightMarginPx),
    )
  ;(deps.globalColorPickerElement.style.left = Math.max(viewportRightMarginPx, enhanceNumberInputsIn) + 'px'),
    (deps.globalColorPickerElement.style.top = syncOpenColorPicker + 'px')
}

export function openColorPickerForInput(deps: ShellControlsDeps, commitColorPickerFromRgbElement: any) {
  if (!commitColorPickerFromRgbElement || commitColorPickerFromRgbElement.disabled) return
  deps.editorCtx.activeColorInputElement &&
    deps.editorCtx.activeColorInputElement !== commitColorPickerFromRgbElement &&
    deps.setWorkspaceHasProject(),
    (deps.editorCtx.activeColorInputElement = commitColorPickerFromRgbElement),
    (deps.editorCtx.activeColorHex = normalizedHexColor(commitColorPickerFromRgbElement.value) || '#000000')
  const updateColorPickerFromPointer = rgbToHsv(hexToRgb2(deps.editorCtx.activeColorHex))
  ;(deps.editorCtx.colorPickerHue = updateColorPickerFromPointer.h),
    (deps.editorCtx.colorPickerSaturation = updateColorPickerFromPointer.s),
    (deps.editorCtx.colorPickerBrightness = updateColorPickerFromPointer.v),
    (deps.globalColorPickerElement.hidden = false),
    deps.openEntityPicker(deps.editorCtx.activeColorHex),
    window.requestAnimationFrame(deps.closeDropdownMenu)
  // 焦点接管 + Esc 关闭。
  // 取色器是「属性面板里的弹层」，打开后键盘用户应当直接停在可输入的地方，
  // 而不是留在触发它的色板上再按若干次 Tab。Esc 绑在取色器自身：
  // 焦点已经在里面，冒泡到它自己就够了，不必再挂一个全局监听。
  bindColorPickerKeyboard(deps)
  const hexInput = deps.globalColorPickerHexTextInputElement
  if (hexInput instanceof HTMLElement) window.requestAnimationFrame(() => hexInput.focus())
}

/**
 * 给取色器挂一次性的 Esc 关闭。
 *
 * 用 `data-hb-esc-bound` 做幂等标记：`openColorPickerForInput` 每次打开都会调用，
 * 不判重就会在同一个元素上叠 N 个监听器（关一次跑 N 次提交）。
 */
function bindColorPickerKeyboard(deps: ShellControlsDeps) {
  const element = deps.globalColorPickerElement
  if (!element || element.dataset.hbEscBound === '1') return
  element.dataset.hbEscBound = '1'
  element.addEventListener('keydown', (event: KeyboardEvent) => {
    if (event.key !== 'Escape') return
    // 先拦下：编辑器顶层也有一份 Escape 处理（退出当前工具/取消选择），
    // 不拦住会「取了色又顺手退出工具」。
    event.preventDefault()
    event.stopPropagation()
    setWorkspaceHasProject(deps)
  })
}

export function setWorkspaceHasProject(deps: ShellControlsDeps) {
  if (!deps.editorCtx.activeColorInputElement) return
  const activeColorInputElement = deps.editorCtx.activeColorInputElement,
    isPositionColorPicker = normalizedHexColor(activeColorInputElement.value) !== deps.editorCtx.activeColorHex
  ;(deps.globalColorPickerElement.hidden = true),
    (deps.editorCtx.activeColorInputElement = null),
    (deps.editorCtx.colorPickerDragPointerId = null),
    isPositionColorPicker &&
      activeColorInputElement.dispatchEvent(
        new Event('change', {
          bubbles: true,
        }),
      ),
    deps.coverKindDraftDocument(activeColorInputElement)
  // 焦点还原：关掉取色器时键盘焦点必须回到最初触发它的输入框，
  // 否则焦点会落到 body（下一次 Tab 从页面开头重新开始）。
  if (activeColorInputElement instanceof HTMLElement && activeColorInputElement.isConnected)
    activeColorInputElement.focus()
}

export function hasActiveProject(deps: ShellControlsDeps) {
  !deps.globalColorPickerElement.hidden &&
    deps.editorCtx.activeColorInputElement?.isConnected &&
    deps.openEntityPicker(deps.editorCtx.activeColorInputElement.value)
}

export function destroyDashboardPreview(
  deps: ShellControlsDeps,
  renderDashboardPreview: Document | HTMLElement = document,
) {
  ;(renderDashboardPreview instanceof HTMLInputElement && renderDashboardPreview.type === 'color'
    ? [renderDashboardPreview]
    : [...(renderDashboardPreview.querySelectorAll?.<HTMLElement>('input[type="color"]') || [])]
  ).forEach((previewPagePath) => {
    deps.colorPickerBoundInputById.has(previewPagePath) ||
      (deps.colorPickerBoundInputById.set(previewPagePath, true),
      (previewPagePath.title = '打开颜色选择器'),
      previewPagePath.addEventListener('pointerdown', (changedPagePath) => {
        changedPagePath.preventDefault(), deps.openColorPickerForInput(previewPagePath)
      }),
      previewPagePath.addEventListener('click', (renderDashboardDisplayLink) =>
        renderDashboardDisplayLink.preventDefault(),
      ),
      previewPagePath.addEventListener('keydown', (renderDashboardPreviewState) => {
        ;['Enter', ' '].includes(renderDashboardPreviewState.key) &&
          (renderDashboardPreviewState.preventDefault(), deps.openColorPickerForInput(previewPagePath))
      }))
  })
}

export function syncWorkspaceEmptyState(deps: ShellControlsDeps, hasPages: any) {
  deps.displayDeviceCountElement.classList.toggle('empty', !hasPages),
    deps.editorCanvasElement.classList.toggle('workspace-empty-state', !hasPages),
    deps.editorCanvasElement.classList.toggle('canvas-placeholder', hasPages),
    (deps.projectActionsButtonElement.disabled = !hasPages),
    (deps.pageNewElement.disabled = !hasPages),
    (deps.popupNewElement.disabled = !hasPages),
    hasPages ||
      // 没有仪表盘时立刻收掉欢迎叠层（上游 `lu()` 的 `Bl.clear()`）：
      // 否则「请从左侧新建仪表盘」会被一层「加载中…」盖住。
      (clearEditorCanvasWelcome(),
      deps.editorCanvasElement.removeAttribute('style'),
      (deps.editorCanvasElement.innerHTML = '<div class="canvas-message"><strong>请从左侧新建仪表盘。</strong></div>'),
      deps.closeProjectMenu(),
      deps.value()),
    deps.renderWorkspaceResolution(),
    deps.unbindDisplayDeviceError()
}

/* 灯光面板（灯光输入、自动灯光、资源删除、弹窗） */
