import { clampNumber, componentLabel } from './editor'
import { domElement, uiButton } from '@/studio/shared/util/dom'
import { escapeHtml } from '@/studio/shared/util/html'
import { bindStepperPress } from '@/studio/shared/util/number-stepper'
import { airflowCanvasOffsetBounds } from '../renderer/renderer'
import { findComponent } from './component-tree'
import { navigateInShell } from '@/studio/platform/shell-navigation'
import { withCsrf } from '@/core/http/index'
import { createScenePopupView } from '../renderer/scene-popup'
import {
  SCENE_POPUP_LAYOUT,
  createScenePopupItem,
  scenePopupEnabled,
  scenePopupItems,
  scenePopupTitle,
} from '../renderer/scene-popup-model'
import { resolveSceneControlMode } from '../renderer/scene-mode'
import { setGestureTarget, sceneModes, sceneModeHint } from '../shared/independent-actions'
import { createScriptActionsInspector } from './independent-action-editor'
import { randomUUID } from '@/core/base/random-uuid'
import { createUiIcon } from '../shared/ui'

/** 导航「套用到其它控件」弹窗的目标选项 —— 从编辑器单体切出。选项行是纯 DOM 构件（零依赖）；`applyNavigationStyleToTargets` 把目标按页面分组渲染进「应用到同类型控件」列表，需要宿主的表单元素引用，按 ctx 注入（唯一外部依赖）。 */

export function createNavigationStyleApplyOption({
  value: optionValue,
  label: optionLabel,
  detail: optionDetail,
  target: isTarget = false,
}: any) {
  const deleteAssetRequestIdElement = domElement(document, 'label', 'navigation-style-apply-option')
  const deleteAssetRequestIdElementElement = document.createElement('input')
  deleteAssetRequestIdElementElement.type = 'checkbox'
  deleteAssetRequestIdElementElement.checked = true
  isTarget
    ? (deleteAssetRequestIdElementElement.dataset.navigationTargetId = optionValue)
    : (deleteAssetRequestIdElementElement.dataset.navigationStyleProperty = optionValue)
  const deleteAssetErrorElement = document.createElement('span')
  if (((deleteAssetErrorElement.textContent = optionLabel), optionDetail)) {
    const deleteAssetRequestIdElementPanel = document.createElement('small')
    deleteAssetRequestIdElementPanel.textContent = optionDetail
    deleteAssetErrorElement.append(deleteAssetRequestIdElementPanel)
  }
  return (
    deleteAssetRequestIdElement.append(deleteAssetRequestIdElementElement, deleteAssetErrorElement),
    deleteAssetRequestIdElement
  )
}

interface NavigationStyleApplyTargetDeps {
  /** 「应用到同类型控件」目标列表容器（宿主 `findElement("#navigation-style-apply-targets")`）。 */
  navigationStyleApplyTargetsElement: any
}

export function renderNavigationStyleApplyTargets(
  deps: NavigationStyleApplyTargetDeps,
  targets: any,
  formatDetail: any,
) {
  const { navigationStyleApplyTargetsElement } = deps
  const deleteAssetErrorById = new Map()
  targets.forEach(({ component: deleteAssetErrorState, page: deleteAssetErrorValue, scope: deleteAssetError }: any) => {
    const styleSourceComponentDraft = deleteAssetError === 'shared' ? 'shared' : deleteAssetErrorValue
    deleteAssetErrorById.has(styleSourceComponentDraft) ||
      deleteAssetErrorById.set(styleSourceComponentDraft, {
        page: deleteAssetErrorValue,
        scope: deleteAssetError,
        components: [] as any[],
      })
    deleteAssetErrorById.get(styleSourceComponentDraft).components.push(deleteAssetErrorState)
  })
  const onDeleteAssetFolderCloseButtonClickById = new Map()
  for (const onDeleteAssetFolderCloseButtonClick of ['shared', 'page']) {
    if (
      !targets.some(
        (onDeleteAssetFolderCancelButtonClick: any) =>
          onDeleteAssetFolderCancelButtonClick.scope === onDeleteAssetFolderCloseButtonClick,
      )
    )
      continue
    const onDeleteAssetFolderCancelButtonClickElement = document.createElement('section')
    onDeleteAssetFolderCancelButtonClickElement.className = 'navigation-style-apply-scope'
    onDeleteAssetFolderCancelButtonClickElement.dataset.styleApplyScope = onDeleteAssetFolderCloseButtonClick
    const onDeleteAssetFolderDialogClickElement = document.createElement('h3')
    onDeleteAssetFolderDialogClickElement.textContent =
      onDeleteAssetFolderCloseButtonClick === 'shared' ? '侧边栏' : '主页面'
    onDeleteAssetFolderCancelButtonClickElement.append(onDeleteAssetFolderDialogClickElement)
    onDeleteAssetFolderCloseButtonClickById.set(
      onDeleteAssetFolderCloseButtonClick,
      onDeleteAssetFolderCancelButtonClickElement,
    )
  }
  for (const {
    page: onDeleteAssetFolderDialogClick,
    scope: deleteAssetFolderClickEvent,
    components: onDeleteAssetFolderDialogClose,
  } of deleteAssetErrorById.values()) {
    const onDeleteAssetFolderDialogCloseElement = domElement(document, 'section', 'navigation-style-apply-page-group')
    const onDeleteAssetFolderDialogCloseElementElement = document.createElement('div')
    onDeleteAssetFolderDialogCloseElementElement.className = 'navigation-style-apply-page-heading'
    const onDeleteAssetFolderDialogCloseElementPanel = document.createElement('strong')
    onDeleteAssetFolderDialogCloseElementPanel.textContent =
      deleteAssetFolderClickEvent === 'shared' ? '所有页面共享' : onDeleteAssetFolderDialogClick?.name || '未命名页面'
    const styleTargetComponentDraftState =
        deleteAssetFolderClickEvent === 'shared'
          ? '侧边栏'
          : '主页面 · ' + onDeleteAssetFolderDialogCloseElementPanel.textContent,
      onDeleteAssetFolderConfirmButtonClickElement = document.createElement('div')
    onDeleteAssetFolderConfirmButtonClickElement.className = 'navigation-style-apply-page-controls'
    const onDeleteAssetFolderConfirmButtonClickElementElement = document.createElement('span'),
      onDeleteAssetFolderConfirmButtonClickElementPanel = document.createElement('button')
    onDeleteAssetFolderConfirmButtonClickElementPanel.type = 'button'
    onDeleteAssetFolderConfirmButtonClickElementPanel.className = 'navigation-style-apply-page-toggle'
    const onDeleteAssetFolderConfirmButtonClickElementSection = document.createElement('div')
    onDeleteAssetFolderConfirmButtonClickElementSection.className = 'navigation-style-apply-page-options'
    onDeleteAssetFolderConfirmButtonClickElementSection.replaceChildren(
      ...onDeleteAssetFolderDialogClose.map((onDeleteAssetFolderConfirmButtonClick: any) =>
        createNavigationStyleApplyOption({
          value: onDeleteAssetFolderConfirmButtonClick.id,
          label: componentLabel(onDeleteAssetFolderConfirmButtonClick),
          detail:
            typeof formatDetail == 'function' ? formatDetail(onDeleteAssetFolderConfirmButtonClick) : formatDetail,
          target: true,
        }),
      ),
    )
    const navigationTargetCheckboxes = [
        ...onDeleteAssetFolderConfirmButtonClickElementSection.querySelectorAll<HTMLInputElement>(
          '[data-navigation-target-id]',
        ),
      ],
      deleteAssetFolderRequestHandler = () => {
        const deleteAssetFolderRequest = navigationTargetCheckboxes.filter(
            (deleteAssetFolderRequestElement) => deleteAssetFolderRequestElement.checked,
          ).length,
          isDeleteAssetFolderRequest = deleteAssetFolderRequest === navigationTargetCheckboxes.length
        onDeleteAssetFolderConfirmButtonClickElementElement.textContent =
          deleteAssetFolderRequest + '/' + navigationTargetCheckboxes.length + ' 个控件'
        onDeleteAssetFolderConfirmButtonClickElementPanel.textContent = isDeleteAssetFolderRequest ? '取消全选' : '全选'
        onDeleteAssetFolderConfirmButtonClickElementPanel.setAttribute(
          'aria-label',
          (isDeleteAssetFolderRequest ? '取消选择' : '全选') + '“' + styleTargetComponentDraftState + '”中的控件',
        )
      }
    onDeleteAssetFolderConfirmButtonClickElementPanel.addEventListener('click', () => {
      const isDeleteAssetFolderRequestActive = !navigationTargetCheckboxes.every(
        (deleteAssetFolderRequestElementElement) => deleteAssetFolderRequestElementElement.checked,
      )
      navigationTargetCheckboxes.forEach((deleteAssetFolderErrorElement) => {
        deleteAssetFolderErrorElement.checked = isDeleteAssetFolderRequestActive
      }),
        deleteAssetFolderRequestHandler()
    })
    onDeleteAssetFolderConfirmButtonClickElementSection.addEventListener('change', deleteAssetFolderRequestHandler)
    onDeleteAssetFolderConfirmButtonClickElement.append(
      onDeleteAssetFolderConfirmButtonClickElementElement,
      onDeleteAssetFolderConfirmButtonClickElementPanel,
    )
    onDeleteAssetFolderDialogCloseElementElement.append(
      onDeleteAssetFolderDialogCloseElementPanel,
      onDeleteAssetFolderConfirmButtonClickElement,
    )
    onDeleteAssetFolderDialogCloseElement.append(
      onDeleteAssetFolderDialogCloseElementElement,
      onDeleteAssetFolderConfirmButtonClickElementSection,
    )
    deleteAssetFolderRequestHandler()
    onDeleteAssetFolderCloseButtonClickById
      .get(deleteAssetFolderClickEvent)
      .append(onDeleteAssetFolderDialogCloseElement)
  }
  navigationStyleApplyTargetsElement.classList.add('grouped-by-page')
  navigationStyleApplyTargetsElement.replaceChildren(...onDeleteAssetFolderCloseButtonClickById.values())
}

// 从编辑器单体迁出（P4 studio 拆分，声明级切片）。选中组件的方向键微调（nudge）。

/** 依赖袋（宿主 `bootEditor` 作用域）：**每次调用现取**的普通对象，等价于闭包读值。本族切片只读不写（外层写入 0），所以不需要 getter / state 袋；宿主侧每个函数一个同名薄转发器，调用点零改写（函数声明保持提升语义）。 */
interface NudgeDeps {
  removalPageEntry: any
  selectedComponentIdsSet: any
  mutateDocument: any
  airConditionerLayerByComponentId: any
}

export function nudgeDeltaXCore(deps: NudgeDeps, nudgeDeltaY: any, nudgedComponentIds: any) {
  const removalPage = deps.removalPageEntry([...deps.selectedComponentIdsSet])
  !removalPage.length ||
    (!nudgeDeltaY && !nudgedComponentIds) ||
    deps.mutateDocument((nudgeDocument: any) => {
      const nudgeComponents = removalPage
        .map((nudgedComponentId: any) => findComponent(nudgeDocument, nudgedComponentId)?.component)
        .filter(Boolean)
      if (
        !nudgeComponents.length ||
        nudgeComponents.some((nudgedComponent: any) => nudgedComponent.properties?.layoutMode === 'fill')
      )
        return
      const airflowComponent =
        nudgeComponents.length === 1 && nudgeComponents[0].type === 'air-conditioner' ? nudgeComponents[0] : null
      if (airflowComponent && deps.airConditionerLayerByComponentId.get(airflowComponent.id) === 'airflow') {
        const airflowWidth = Math.max(1, Number(airflowComponent.position?.width || 100)),
          airflowHeight = Math.max(1, Number(airflowComponent.position?.height || 100)),
          airflowOffsetBounds = airflowCanvasOffsetBounds(airflowComponent, nudgeDocument.canvas)
        airflowComponent.properties = {
          ...(airflowComponent.properties || {}),
          airflowOffsetX: clampNumber(
            Number(airflowComponent.properties?.airflowOffsetX ?? -75) + (nudgeDeltaY / airflowWidth) * 100,
            airflowOffsetBounds.minX,
            airflowOffsetBounds.maxX,
          ),
          airflowOffsetY: clampNumber(
            Number(airflowComponent.properties?.airflowOffsetY ?? 34) + (nudgedComponentIds / airflowHeight) * 100,
            airflowOffsetBounds.minY,
            airflowOffsetBounds.maxY,
          ),
        }
        return
      }
      const nudgeCanvasWidth = Number(nudgeDocument.canvas?.width || 2778),
        nudgeCanvasHeight = Number(nudgeDocument.canvas?.height || 1940),
        nudgeMinDeltaX = Math.max(
          ...nudgeComponents.map(
            (minXComponent: any) =>
              -Number(minXComponent.position?.width || 100) / 2 - Number(minXComponent.position?.x || 0),
          ),
        ),
        nudgeMaxDeltaX = Math.min(
          ...nudgeComponents.map(
            (maxXComponent: any) =>
              nudgeCanvasWidth -
              Number(maxXComponent.position?.width || 100) / 2 -
              Number(maxXComponent.position?.x || 0),
          ),
        ),
        nudgeMinDeltaY = Math.max(
          ...nudgeComponents.map(
            (minYComponent: any) =>
              -Number(minYComponent.position?.height || 100) / 2 - Number(minYComponent.position?.y || 0),
          ),
        ),
        nudgeMaxDeltaY = Math.min(
          ...nudgeComponents.map(
            (maxYComponent: any) =>
              nudgeCanvasHeight -
              Number(maxYComponent.position?.height || 100) / 2 -
              Number(maxYComponent.position?.y || 0),
          ),
        ),
        clampedNudgeDeltaX = clampNumber(nudgeDeltaY, nudgeMinDeltaX, nudgeMaxDeltaX),
        clampedNudgeDeltaY = clampNumber(nudgedComponentIds, nudgeMinDeltaY, nudgeMaxDeltaY)
      for (const nudgedComponentItem of nudgeComponents) {
        if (airflowComponent) {
          const nudgedComponentWidth = Math.max(1, Number(nudgedComponentItem.position?.width || 100)),
            nudgedComponentHeight = Math.max(1, Number(nudgedComponentItem.position?.height || 100)),
            nextNudgePosition = {
              ...(nudgedComponentItem.position || {}),
              x: Number(nudgedComponentItem.position?.x || 0) + clampedNudgeDeltaX,
              y: Number(nudgedComponentItem.position?.y || 0) + clampedNudgeDeltaY,
            },
            nudgedAirflowBounds = airflowCanvasOffsetBounds(
              {
                ...nudgedComponentItem,
                position: nextNudgePosition,
              },
              nudgeDocument.canvas,
            )
          nudgedComponentItem.properties = {
            ...(nudgedComponentItem.properties || {}),
            airflowOffsetX: clampNumber(
              Number(nudgedComponentItem.properties?.airflowOffsetX ?? -75) -
                (clampedNudgeDeltaX / nudgedComponentWidth) * 100,
              nudgedAirflowBounds.minX,
              nudgedAirflowBounds.maxX,
            ),
            airflowOffsetY: clampNumber(
              Number(nudgedComponentItem.properties?.airflowOffsetY ?? 34) -
                (clampedNudgeDeltaY / nudgedComponentHeight) * 100,
              nudgedAirflowBounds.minY,
              nudgedAirflowBounds.maxY,
            ),
          }
        }
        nudgedComponentItem.position = {
          ...(nudgedComponentItem.position || {}),
          x: Number(nudgedComponentItem.position?.x || 0) + clampedNudgeDeltaX,
          y: Number(nudgedComponentItem.position?.y || 0) + clampedNudgeDeltaY,
        }
      }
    })
}

/** 检查器数字输入增强（± 步进器）—— 从编辑器单体切出。 */

function stepNumberInput(changedPagePathElement: any, stepDelta: any) {
  if (!changedPagePathElement || !changedPagePathElement.isConnected) return false
  if (changedPagePathElement.disabled || changedPagePathElement.readOnly) return false
  const dashboardName = changedPagePathElement.value
  try {
    stepDelta > 0 ? changedPagePathElement.stepUp() : changedPagePathElement.stepDown()
  } catch {
    const shouldShowDisplayLinkState =
        Number(changedPagePathElement.dataset?.numberStep) || Number(changedPagePathElement.step) || 1,
      shouldShowDisplayLinkValue = Number(changedPagePathElement.value) || 0,
      shouldShowDisplayLink = changedPagePathElement.min === '' ? -Infinity : Number(changedPagePathElement.min),
      dashboardDisplayUrl = changedPagePathElement.max === '' ? Infinity : Number(changedPagePathElement.max)
    changedPagePathElement.value = String(
      clampNumber(
        shouldShowDisplayLinkValue + shouldShowDisplayLinkState * stepDelta,
        shouldShowDisplayLink,
        dashboardDisplayUrl,
      ),
    )
  }
  return changedPagePathElement.value === dashboardName
    ? false
    : (changedPagePathElement.dispatchEvent(
        new Event('input', {
          bubbles: true,
        }),
      ),
      true)
}

interface NumberStepperDeps {
  /** 「已装过步进器」的输入元素去重集合（宿主每实例一份，按引用注入）。 */
  enhancedNumberInputsSet: WeakSet<any>
}

/** 编辑器内所有数字输入统一挂步进器（属性面板、配置弹窗、项目对话框、取色器、自动导图基础光、组合弹窗折线阈值等）。 */
const NUMBER_STEPPER_INPUT_SELECTOR = 'input[type="number"]'
const RANGE_STEPPER_INPUT_SELECTOR = 'input[type="range"]'
/** 已有自管步进器的容器/控件：跳过，避免重复包裹或与 `.plan2-range-editor` 自带步进器冲突。 */
const NUMBER_STEPPER_OWNED_SELECTOR = '.inspector-number-control, .number-stepper, .plan2-range-editor'
/** 滑条步进器只接管属性面板与配置弹窗内的 range（取色器色相、设备运行面板等保持原样）。 */
const RANGE_STEPPER_SCOPE_SELECTOR = '.inspector-form, .i3d-editor, .i3d-vacuum-map-editor'
/** 墙体透明度行滑条旁已有带步进器的百分比输入框，不再给滑条重复挂一套按钮。 */
const RANGE_STEPPER_OWNED_SELECTOR =
  '.inspector-range-control, .inspector-number-control, .number-stepper, .i3d-wall-opacity-row'

function collectStepperInputs(lastSeenTimestamp: Document | HTMLElement, selector: string) {
  if (lastSeenTimestamp instanceof HTMLInputElement && lastSeenTimestamp.matches(selector)) return [lastSeenTimestamp]
  if (lastSeenTimestamp instanceof HTMLElement || lastSeenTimestamp instanceof Document)
    return [...lastSeenTimestamp.querySelectorAll<HTMLInputElement>(selector)]
  return []
}

function rangeDecimals(value: number) {
  if (!Number.isFinite(value)) return 0
  const text = String(value)
  const exponentIndex = text.indexOf('e-')
  if (exponentIndex >= 0) return Math.min(10, Number(text.slice(exponentIndex + 2)) || 0)
  const dotIndex = text.indexOf('.')
  return dotIndex >= 0 ? Math.min(10, text.length - dotIndex - 1) : 0
}

function stepRangeInput(rangeInput: HTMLInputElement, stepDirection: number) {
  const currentValue = Number(rangeInput.value)
  if (!Number.isFinite(currentValue)) return false
  const parsedStep = Number(rangeInput.step)
  const stepValue = Number.isFinite(parsedStep) && parsedStep > 0 ? parsedStep : 1
  const minValue = rangeInput.min === '' ? -Infinity : Number(rangeInput.min)
  const maxValue = rangeInput.max === '' ? Infinity : Number(rangeInput.max)
  let nextValue = currentValue + stepValue * stepDirection
  if (Number.isFinite(minValue)) nextValue = Math.max(minValue, nextValue)
  if (Number.isFinite(maxValue)) nextValue = Math.min(maxValue, nextValue)
  nextValue = Number(nextValue.toFixed(Math.min(10, Math.max(rangeDecimals(currentValue), rangeDecimals(stepValue)))))
  if (!Number.isFinite(nextValue) || nextValue === currentValue) return false
  rangeInput.value = String(nextValue)
  rangeInput.dispatchEvent(new Event('input', { bubbles: true }))
  return true
}

export function formatLastSeen(deps: NumberStepperDeps, lastSeenTimestamp: Document | HTMLElement = document) {
  const { enhancedNumberInputsSet } = deps
  const sources = collectStepperInputs(lastSeenTimestamp, NUMBER_STEPPER_INPUT_SELECTOR)
  for (const formatDisplayTokenExpiryElement of sources) {
    if (
      enhancedNumberInputsSet.has(formatDisplayTokenExpiryElement) ||
      formatDisplayTokenExpiryElement.closest(NUMBER_STEPPER_OWNED_SELECTOR) ||
      // 3D 户型图页面有一套互斥全局 CSS（不加载 app.css），编辑器步进器壳不能注入到它的 DOM。
      formatDisplayTokenExpiryElement.closest('.studio-chrome-root')
    )
      continue
    enhancedNumberInputsSet.add(formatDisplayTokenExpiryElement)
    const formatDisplayTokenExpiryElementElement = domElement(document, 'span', 'inspector-number-control')
    const displayDeviceElement = domElement(document, 'span', 'inspector-number-steppers')
    const displayDeviceHandler = (displayDevice: any, loadDisplayPairingCodes: any, pairingCodes: any) => {
      const pairingsEmptyElement = document.createElement('button')
      return (
        (pairingsEmptyElement.type = 'button'),
        (pairingsEmptyElement.tabIndex = -1),
        (pairingsEmptyElement.className = 'inspector-number-stepper'),
        pairingsEmptyElement.setAttribute('aria-label', loadDisplayPairingCodes),
        (pairingsEmptyElement.innerHTML =
          '<svg viewBox="0 0 10 6" aria-hidden="true"><path d="' + pairingCodes + '"></path></svg>'),
        bindStepperPress(
          pairingsEmptyElement,
          formatDisplayTokenExpiryElement,
          () => stepNumberInput(formatDisplayTokenExpiryElement, displayDevice),
          { stopWhenDisconnected: true, releaseOnBlur: true },
        ),
        pairingsEmptyElement
      )
    }
    displayDeviceElement.append(
      displayDeviceHandler(1, '增加数值', 'M1 5 5 1l4 4'),
      displayDeviceHandler(-1, '减少数值', 'M1 1 5 5l4-4'),
    )
    formatDisplayTokenExpiryElement.before(formatDisplayTokenExpiryElementElement)
    formatDisplayTokenExpiryElementElement.append(formatDisplayTokenExpiryElement, displayDeviceElement)
    let isPairingsEmptyElementActive = false
    formatDisplayTokenExpiryElement.addEventListener('keydown', (pairingsEmptyElementConfig) => {
      ;['ArrowUp', 'ArrowDown'].includes(pairingsEmptyElementConfig.key) &&
        (pairingsEmptyElementConfig.preventDefault(),
        (isPairingsEmptyElementActive =
          stepNumberInput(formatDisplayTokenExpiryElement, pairingsEmptyElementConfig.key === 'ArrowUp' ? 1 : -1) ||
          isPairingsEmptyElementActive))
    })
    formatDisplayTokenExpiryElement.addEventListener('keyup', (pairingsEmptyElementRef) => {
      !['ArrowUp', 'ArrowDown'].includes(pairingsEmptyElementRef.key) ||
        !isPairingsEmptyElementActive ||
        ((isPairingsEmptyElementActive = false),
        formatDisplayTokenExpiryElement.dispatchEvent(
          new Event('change', {
            bubbles: true,
          }),
        ))
    })
  }
  for (const rangeInputElement of collectStepperInputs(lastSeenTimestamp, RANGE_STEPPER_INPUT_SELECTOR)) {
    if (
      enhancedNumberInputsSet.has(rangeInputElement) ||
      rangeInputElement.closest(RANGE_STEPPER_OWNED_SELECTOR) ||
      rangeInputElement.closest('.studio-chrome-root') ||
      !rangeInputElement.closest(RANGE_STEPPER_SCOPE_SELECTOR)
    )
      continue
    enhancedNumberInputsSet.add(rangeInputElement)
    const rangeControlElement = domElement(document, 'span', 'inspector-range-control')
    const rangeSteppersElement = domElement(document, 'span', 'inspector-range-steppers')
    const createRangeStepper = (stepDirection: number, label: string, path: string) => {
      const rangeStepperButton = document.createElement('button')
      rangeStepperButton.type = 'button'
      rangeStepperButton.tabIndex = -1
      rangeStepperButton.className = 'inspector-number-stepper'
      rangeStepperButton.setAttribute('aria-label', label)
      rangeStepperButton.innerHTML = '<svg viewBox="0 0 10 6" aria-hidden="true"><path d="' + path + '"></path></svg>'
      bindStepperPress(rangeStepperButton, rangeInputElement, () => stepRangeInput(rangeInputElement, stepDirection), {
        stopWhenDisconnected: true,
        releaseOnBlur: true,
      })
      return rangeStepperButton
    }
    rangeSteppersElement.append(
      createRangeStepper(1, '增加数值', 'M1 5 5 1l4 4'),
      createRangeStepper(-1, '减少数值', 'M1 1 5 5l4-4'),
    )
    rangeInputElement.before(rangeControlElement)
    rangeControlElement.append(rangeInputElement, rangeSteppersElement)
  }
}

/** studio 编辑器请求面：`requestJson`（超时 / 中止 / CSRF / 401-403 跳转）+ 认证跳转闩。P4 从编辑器单体切出（6e）。 */

const DEFAULT_REQUEST_TIMEOUT_MS = 20000

interface RequestJsonDeps {
  /** 「认证跳转只做一次」闩。由宿主 `bootEditor` 每实例创建一份（teardown → boot 会重置），所以**不能**提到模块作用域 —— 那会变成跨实例共享，与原地闭包语义不等价。 */
  authRedirectState: { started: boolean }
}

function startAuthRedirect(deps: RequestJsonDeps, targetPath: any, _replaceCurrent = false) {
  if (deps.authRedirectState.started) return // 同文档内路由：编辑器已具备 boot/teardown，不必整页跳转清文档。
  deps.authRedirectState.started = true
  navigateInShell(String(targetPath || '/login'))
}

export async function requestJson(deps: RequestJsonDeps, requestPath: any, requestOptions: Record<string, any> = {}) {
  const { timeoutMs = DEFAULT_REQUEST_TIMEOUT_MS, signal: callerSignal, ...fetchOptions } = requestOptions,
    requestAbort = new AbortController()
  let requestTimer: any = null,
    requestTimedOut = false
  const abortOnCallerSignal = () => requestAbort.abort(callerSignal?.reason)
  if (timeoutMs > 0)
    requestTimer = setTimeout(() => {
      requestTimedOut = true
      requestAbort.abort()
    }, timeoutMs)
  if (callerSignal)
    callerSignal.aborted
      ? abortOnCallerSignal()
      : callerSignal.addEventListener('abort', abortOnCallerSignal, { once: true })
  let responseText
  try {
    // homeos CsrfMiddleware 对变更类请求校验 X-CSRF-Token；这里统一补齐（豁免端点也可安全携带）。
    const requestHeaders = withCsrf(fetchOptions.headers, fetchOptions.method || (fetchOptions.body ? 'POST' : 'GET'))
    responseText = await fetch('/api/v1' + requestPath, {
      cache: 'no-store',
      ...fetchOptions,
      signal: requestAbort.signal,
      headers: fetchOptions.body
        ? {
            'Content-Type': 'application/json',
            ...requestHeaders,
          }
        : requestHeaders,
    })
  } catch (requestError: any) {
    if (requestTimedOut) {
      const timeoutError = new Error(
        '请求超时：' + requestPath.split('?')[0] + '（超过 ' + Math.round(timeoutMs / 1000) + ' 秒无响应）',
      )
      window.HomeOSLog?.error!(timeoutError, { path: requestPath, phase: 'request-timeout' })!
      throw timeoutError
    }
    throw requestError
  } finally {
    requestTimer !== null && clearTimeout(requestTimer)
    callerSignal && callerSignal.removeEventListener('abort', abortOnCallerSignal)
  }
  const text = responseText.status === 204 ? '' : await responseText.text()
  let responseBody: any = null
  if (text)
    try {
      responseBody = JSON.parse(text)
    } catch {
      if (responseText.ok)
        throw new Error('接口返回格式异常：' + requestPath.split('?')[0] + '（HTTP ' + responseText.status + '）')
    }
  if (responseText.status === 401) {
    startAuthRedirect(deps, '/login')
    const error = new Error('登录状态已失效。')
    throw window.HomeOSLog?.linkError!(error, responseText)! || error
  }
  if (responseText.status === 403 && responseBody?.detail?.code === 'LICENSE_RESTRICTED') {
    startAuthRedirect(deps, '/activate', true)
    const errorPhaseState = new Error('授权已失效，请重新激活。')
    throw window.HomeOSLog?.linkError!(errorPhaseState, responseText)! || errorPhaseState
  }
  if (!responseText.ok) {
    const homeParts = responseBody?.detail,
      slice = text.trim().slice(0, 240),
      valueState: Error & { code?: string } = new Error(
        typeof homeParts == 'string'
          ? homeParts
          : homeParts?.message ||
              '请求失败：' +
                requestPath.split('?')[0] +
                '（HTTP ' +
                responseText.status +
                '）' +
                (slice ? ' · ' + slice : ''),
      )
    throw (
      homeParts && typeof homeParts == 'object' && homeParts.code && (valueState.code = homeParts.code),
      window.HomeOSLog?.linkError!(valueState, responseText)! || valueState
    )
  }
  return responseBody
}

// 从编辑器单体迁出（P4 studio 拆分，声明级切片）。备份/复制对话框装配与执行。

/** 依赖袋（宿主 `bootEditor` 作用域）：**每次调用现取**的普通对象，等价于闭包读值。本族切片只读不写（外层写入 0），所以不需要 getter / state 袋；宿主侧每个函数一个同名薄转发器，调用点零改写（函数声明保持提升语义）。 */
interface RunCopyBackupDeps {
  closePopupRenameDialog: any
  closeOtherPickerMenus: any
  imageAssetLargePreviewImageElement: any
  popupBeingRenamedValue: any
  hideAssetLargePreview: any
  handleOperationError: any
}

export function renderPagedPickerDialog(
  deps: RunCopyBackupDeps,
  {
    kind: popupBeingRenamedConfig,
    title: popupBeingRenamedRef,
    subtitle: popupBeingRenamedEntry = '',
    searchPlaceholder: popupBeingRenamedRecord,
    triggerButton: popupBeingRenamedName,
    pageSize: recoveredComponentIdState,
    initialPage: initialPageNumber = 1,
    selectedText: selectedTextValue = '',
    emptyText: recoveryCancelEventState,
    itemClass: itemClassName = '',
    getPage: onErrorDialogConfirmButtonClickState,
    renderItem: onErrorDialogClickState,
    renderLeadingItems: errorDialogClickEventValue = null,
    renderTrailingItems: onShowSharedComponentsButtonClickState = null,
    buildToolbar: onShowPageComponentsButtonClickState = null,
    onSelect: onAddComponentButtonClickState,
    onDelete: onPopupNewButtonClick = null,
    onItemHover: onPopupNameCloseButtonClick = null,
    closeLegacyPickers: onPopupNameCancelButtonClick = true,
    renderSelectedActions: onPopupNameFormSubmit = null,
    renderSelectedContent: popupNameSubmitEvent = null,
  }: any,
) {
  deps.closePopupRenameDialog()
  onPopupNameCancelButtonClick && deps.closeOtherPickerMenus()
  const popupNameSubmitEventElement = document.createElement('dialog')
  popupNameSubmitEventElement.className = 'editor-paged-picker-dialog'
  popupNameSubmitEventElement.dataset.editorPickerKind = popupBeingRenamedConfig
  popupNameSubmitEventElement.setAttribute('aria-label', String(popupBeingRenamedRef || '选择内容'))
  const popupNameSubmitEventElementElement = document.createElement('div')
  popupNameSubmitEventElementElement.className =
    'editor-paged-picker-card' + (onShowPageComponentsButtonClickState ? ' with-toolbar' : '')
  const popupNameSubmitEventElementPanel = domElement(document, 'div', 'editor-paged-picker-heading')
  const popupNameSubmitEventElementSection = domElement(
    document,
    'div',
    popupBeingRenamedEntry ? 'editor-paged-picker-heading-copy has-subtitle' : 'editor-paged-picker-heading-copy',
  )
  const popupNameSubmitEventElementCard = domElement(document, 'strong', null, popupBeingRenamedRef)
  const popupNameSubmitEventElementBar = document.createElement('span')
  popupNameSubmitEventElementBar.textContent = popupBeingRenamedEntry
  popupNameSubmitEventElementSection.append(popupNameSubmitEventElementCard)
  popupBeingRenamedEntry && popupNameSubmitEventElementSection.append(popupNameSubmitEventElementBar)
  const popupNameSubmitEventElementList = uiButton(document, {
    className: 'editor-paged-picker-close',
    ariaLabel: '关闭',
  })
  popupNameSubmitEventElementList.textContent = '×'
  popupNameSubmitEventElementPanel.append(popupNameSubmitEventElementSection, popupNameSubmitEventElementList)
  const popupNameInputElement = document.createElement('div')
  popupNameInputElement.className = 'editor-paged-picker-toolbar'
  popupNameInputElement.hidden = !onShowPageComponentsButtonClickState
  const popupNameInputPanel = domElement(document, 'label', 'editor-paged-picker-search')
  const popupNameInputSection = document.createElement('input')
  popupNameInputSection.type = 'search'
  popupNameInputSection.placeholder = popupBeingRenamedRecord
  popupNameInputSection.autocomplete = 'off'
  popupNameInputPanel.append(popupNameInputSection)
  const templateItemElementElement = domElement(document, 'div', 'editor-paged-picker-selected')
  const templatePagePathValue = selectedTextValue || (popupBeingRenamedConfig === 'entity' ? '不使用实体' : '')
  if (((templateItemElementElement.hidden = !templatePagePathValue), templatePagePathValue)) {
    const popupNameInputCard = document.createElement('span')
    if (
      ((popupNameInputCard.className = 'editor-paged-picker-current-label'),
      (popupNameInputCard.textContent = '当前选择'),
      templateItemElementElement.append(popupNameInputCard),
      popupNameSubmitEvent)
    )
      templateItemElementElement.append(
        ...(popupNameSubmitEvent({
          selectedText: selectedTextValue,
          selectedValueText: templatePagePathValue,
        }) || []),
      )
    else {
      const popupNameInputBar = document.createElement('strong')
      popupNameInputBar.textContent = templatePagePathValue
      popupNameInputBar.title = templatePagePathValue
      templateItemElementElement.append(popupNameInputBar)
    }
  }
  if (onPopupNameFormSubmit) {
    const popupNameInput = onPopupNameFormSubmit({
      controller: null as any,
    })
    popupNameInput?.length &&
      (templateItemElementElement.classList.add('has-actions'),
      (templateItemElementElement.hidden = false),
      templateItemElementElement.append(...popupNameInput))
  }
  const popupNameInputList = document.createElement('div')
  popupNameInputList.className = ('editor-paged-picker-items ' + itemClassName).trim()
  popupNameInputList.setAttribute('role', 'listbox')
  const popupNameInputRow = domElement(document, 'div', 'editor-paged-picker-footer')
  const popupNameInputBox = domElement(document, 'span', 'editor-paged-picker-status')
  const popupNameInputStack = domElement(document, 'div', 'editor-paged-picker-pagination')
  const popupNameInputColumn = document.createElement('button')
  popupNameInputColumn.type = 'button'
  popupNameInputColumn.textContent = '上一页'
  const popupNameInputTrack = document.createElement('input')
  popupNameInputTrack.type = 'text'
  popupNameInputTrack.inputMode = 'numeric'
  popupNameInputTrack.setAttribute('aria-label', '页码')
  const popupNameInputHandle = document.createElement('span'),
    popupNameInputAnchor = document.createElement('button')
  popupNameInputAnchor.type = 'button'
  popupNameInputAnchor.textContent = '下一页'
  popupNameInputStack.append(popupNameInputColumn, popupNameInputTrack, popupNameInputHandle, popupNameInputAnchor)
  popupNameInputRow.append(popupNameInputBox, popupNameInputStack)
  popupNameSubmitEventElementElement.append(
    popupNameSubmitEventElementPanel,
    popupNameInputElement,
    popupNameInputPanel,
    templateItemElementElement,
    popupNameInputList,
    popupNameInputRow,
  )
  popupNameSubmitEventElement.append(popupNameSubmitEventElementElement)
  document.body.append(popupNameSubmitEventElement)
  let popupNameInputState: any = null,
    pickerGeneration = 0,
    isPopupId = false
  const popupIdConfig = {
      page: Math.max(1, Number(initialPageNumber) || 1),
      total: 0,
      pageCount: 1,
      query: '',
    },
    popupIdRef = {
      kind: popupBeingRenamedConfig,
      dialog: popupNameSubmitEventElement,
      triggerButton: popupBeingRenamedName,
      state: popupIdConfig,
      refresh({ resetPage: popupIdEntry = false } = {}) {
        return (popupIdEntry && (popupIdConfig.page = 1), popupIdRecord())
      },
      rebuildToolbar() {
        !onShowPageComponentsButtonClickState ||
          isPopupId ||
          (popupNameInputElement.replaceChildren(),
          onShowPageComponentsButtonClickState({
            toolbar: popupNameInputElement,
            controller: popupIdRef,
          }),
          (popupNameInputElement.hidden = !popupNameInputElement.childElementCount))
      },
      close() {
        isPopupId || (popupNameSubmitEventElement.open ? popupNameSubmitEventElement.close() : closeCopyBackupDialog())
      },
    }
  function closeCopyBackupDialog() {
    isPopupId ||
      ((isPopupId = true),
      window.clearTimeout(popupNameInputState),
      (pickerGeneration += 1),
      popupBeingRenamedName?.setAttribute('aria-expanded', 'false'),
      popupNameInputList.replaceChildren(),
      popupNameInputElement.replaceChildren(),
      popupNameSubmitEventElement.contains(deps.imageAssetLargePreviewImageElement) &&
        document.body.append(deps.imageAssetLargePreviewImageElement),
      popupNameSubmitEventElement.remove(),
      deps.popupBeingRenamedValue === popupIdRef && (deps.popupBeingRenamedValue = null),
      deps.hideAssetLargePreview())
  }
  async function popupIdRecord() {
    const currentComponentScopeState = ++pickerGeneration
    popupNameInputList.setAttribute('aria-busy', 'true')
    popupNameInputBox.textContent = '正在加载…'
    popupNameInputColumn.disabled = true
    popupNameInputAnchor.disabled = true
    try {
      const activeGroupEntryState = await onErrorDialogConfirmButtonClickState({
        query: popupIdConfig.query,
        page: popupIdConfig.page,
        pageSize: recoveredComponentIdState,
      })
      if (isPopupId || currentComponentScopeState !== pickerGeneration) return
      if (
        ((popupIdConfig.total = Math.max(0, Number(activeGroupEntryState.total) || 0)),
        (popupIdConfig.pageCount = Math.max(1, Math.ceil(popupIdConfig.total / recoveredComponentIdState))),
        popupIdConfig.page > popupIdConfig.pageCount)
      ) {
        popupIdConfig.page = popupIdConfig.pageCount
        await popupIdRecord()
        return
      }
      const activeGroupChildComponentState = errorDialogClickEventValue
          ? errorDialogClickEventValue(popupIdConfig)
          : [],
        availableItemsState = (activeGroupEntryState.items || []).map((popupNameDraftDocument: any) =>
          onErrorDialogClickState(popupNameDraftDocument),
        )
      if (!availableItemsState.length) {
        const popupToRenameElement = document.createElement('div')
        popupToRenameElement.className = 'editor-paged-picker-empty'
        popupToRenameElement.textContent = recoveryCancelEventState
        availableItemsState.push(popupToRenameElement)
      }
      onShowSharedComponentsButtonClickState &&
        popupIdConfig.page === popupIdConfig.pageCount &&
        availableItemsState.push(...(onShowSharedComponentsButtonClickState(popupIdConfig) || []))
      popupNameInputList.replaceChildren(...activeGroupChildComponentState, ...availableItemsState)
      popupNameInputList.scrollTop = 0
      popupNameInputTrack.value = String(popupIdConfig.page)
      popupNameInputHandle.textContent = '/ ' + popupIdConfig.pageCount
      popupNameInputBox.textContent =
        '第 ' + popupIdConfig.page + ' / ' + popupIdConfig.pageCount + ' 页 · 共 ' + popupIdConfig.total + ' 项'
      popupNameInputColumn.disabled = popupIdConfig.page <= 1
      popupNameInputAnchor.disabled = popupIdConfig.page >= popupIdConfig.pageCount
    } catch (caughtErrorText: any) {
      if (isPopupId || currentComponentScopeState !== pickerGeneration) return
      const popupToRenameElementElement = document.createElement('div')
      popupToRenameElementElement.className = 'editor-paged-picker-empty error'
      popupToRenameElementElement.textContent = '加载失败，请稍后重试'
      popupNameInputList.replaceChildren(popupToRenameElementElement)
      popupNameInputBox.textContent = '加载失败'
      deps.handleOperationError(caughtErrorText)
    } finally {
      !isPopupId && currentComponentScopeState === pickerGeneration && popupNameInputList.removeAttribute('aria-busy')
    }
  }
  return (
    popupNameSubmitEventElementList.addEventListener('click', () => popupIdRef.close()),
    popupNameSubmitEventElement.addEventListener('cancel', (onPopupSelectChangeState) => {
      onPopupSelectChangeState.preventDefault()
      popupIdRef.close()
    }),
    popupNameSubmitEventElement.addEventListener('click', (popupMatch) => {
      popupMatch.target === popupNameSubmitEventElement && popupIdRef.close()
    }),
    popupNameSubmitEventElement.addEventListener('close', closeCopyBackupDialog, {
      once: true,
    }),
    popupNameInputSection.addEventListener('input', () => {
      window.clearTimeout(popupNameInputState)
      popupNameInputState = window.setTimeout(() => {
        ;(popupIdConfig.query = popupNameInputSection.value.trim()), (popupIdConfig.page = 1), popupIdRecord()
      }, 160)
    }),
    popupNameInputColumn.addEventListener('click', () => {
      popupIdConfig.page <= 1 || ((popupIdConfig.page -= 1), popupIdRecord())
    }),
    popupNameInputAnchor.addEventListener('click', () => {
      popupIdConfig.page >= popupIdConfig.pageCount || ((popupIdConfig.page += 1), popupIdRecord())
    }),
    popupNameInputTrack.addEventListener('change', () => {
      const trunc = Math.trunc(Number(popupNameInputTrack.value))
      popupIdConfig.page = clampNumber(Number.isFinite(trunc) ? trunc : popupIdConfig.page, 1, popupIdConfig.pageCount)
      popupIdRecord()
    }),
    popupNameInputList.addEventListener('pointerover', (onPopupSelectChange) => {
      const popupListItemElementElement = (onPopupSelectChange.target as Element).closest<HTMLElement>(
        '[data-editor-picker-value]',
      )
      !popupListItemElementElement ||
        popupListItemElementElement.contains(onPopupSelectChange.relatedTarget as Node) ||
        onPopupNameCloseButtonClick?.(
          popupListItemElementElement.dataset.editorPickerValue,
          popupListItemElementElement,
        )
    }),
    popupNameInputList.addEventListener('pointerleave', deps.hideAssetLargePreview),
    popupNameInputList.addEventListener('scroll', deps.hideAssetLargePreview),
    popupNameInputList.addEventListener('click', (onPopupListClick) => {
      const onPopupListClickElement = (onPopupListClick.target as Element).closest<HTMLElement>(
        '[data-delete-user-asset]',
      )
      if (onPopupListClickElement && onPopupNewButtonClick) {
        onPopupListClick.preventDefault()
        onPopupListClick.stopPropagation()
        const deleteUserAsset = onPopupListClickElement.dataset.deleteUserAsset
        popupIdRef.close()
        onPopupNewButtonClick(deleteUserAsset)
        return
      }
      const popupListClickEventElement = (onPopupListClick.target as Element).closest<HTMLElement>(
        '[data-editor-picker-value]',
      )
      if (!popupListClickEventElement || !popupNameInputList.contains(popupListClickEventElement)) return
      const editorPickerValue = popupListClickEventElement.dataset.editorPickerValue
      popupIdRef.close()
      onAddComponentButtonClickState(editorPickerValue)
    }),
    templateItemElementElement.addEventListener('click', (popupListClickEvent) => {
      const popupListItemElement = (popupListClickEvent.target as Element).closest<HTMLElement>(
        '[data-editor-picker-value]',
      )
      if (!popupListItemElement || !templateItemElementElement.contains(popupListItemElement)) return
      const pickerValue = popupListItemElement.dataset.editorPickerValue
      popupIdRef.close()
      onAddComponentButtonClickState(pickerValue)
    }),
    (deps.popupBeingRenamedValue = popupIdRef),
    popupBeingRenamedName?.setAttribute('aria-expanded', 'true'),
    popupIdRef.rebuildToolbar(),
    popupNameSubmitEventElement.showModal(),
    popupIdRecord(),
    window.requestAnimationFrame(() =>
      popupNameInputSection.focus({
        preventScroll: true,
      }),
    ),
    popupIdRef
  )
}

/** 情景弹窗编辑器（`scene-popup-editor`）。 */

/** 可编辑属性：`[键, 标签, 控件类型, min?, max?, step?]`。 */
const SCENE_PROPERTY_FIELDS: ReadonlyArray<readonly [string, string, string, number?, number?, number?]> = [
  ['mainText', '主文字', 'text'],
  ['mainColor', '颜色', 'color'],
  ['mainSize', '大小', 'number', 1, 500],
  ['mainWeight', '笔画粗细', 'number', 0, 3, 0.1],
  ['mainSpacing', '字间距', 'number', -20, 100, 0.1],
  ['secondaryText', '副文字', 'text'],
  ['secondaryColor', '颜色', 'color'],
  ['secondarySize', '大小', 'number', 1, 500],
  ['secondaryWeight', '笔画粗细', 'number', 0, 3, 0.1],
  ['secondarySpacing', '字间距', 'number', -20, 100, 0.1],
]

const SCENE_POPUP_FORM_DEFAULTS = createScenePopupItem('form-defaults').properties as any

interface ScenePopupEditorStatus {
  dirty: boolean
  canSave: boolean
  canUndo: boolean
  canRedo: boolean
}

interface ScenePopupEditorHost {
  /** 编辑器根容器（通常是 `<main>`）。挂载时会被加上 `hb-scene-popup-editor-host`。 */
  host: HTMLElement
  /** 当前正在编辑的控件；关闭或切换控件后返回 `null`，编辑器会自动停写。 */
  getOwner(): any
  /** 运行期实体状态表，用于预览里的开关/可用状态。 */
  states(): Map<string, any>
  /** 页面主题（`default` / `warm-wood`），决定属性默认色。 */
  sceneStyle(): string
  entityName(entityId?: string): string
  enhance?(container: HTMLElement): void
  syncControls?(container: HTMLElement): void
  status(): ScenePopupEditorStatus
  change(mutator: (owner: any) => void): Promise<any>
  undo(): Promise<any>
  redo(): Promise<any>
  save(): Promise<any>
  preview(): void
  pickEntity(triggerButton: HTMLElement, popupItem: any, onPick: (entityId: string) => void): void
  pickIcon(triggerButton: HTMLElement, popupItem: any, onPick: (icon: string) => void): void
  /** 打开独立动作选择器；`onPick` 在确认目标（或清除）后写回当前情景项。 */
  pickGesture?(triggerButton: HTMLElement, trigger: string, popupItem: any, onPick: (target: any) => void): void
  onError?(error: any): void
  onClose?(): void
  document?: Document
}

export function createScenePopupEditor(scenePopupEditorHost: ScenePopupEditorHost) {
  const editorDocument = scenePopupEditorHost.document || document
  const editorRoot = domElement(editorDocument, 'section', 'hb-scene-popup-editor')
  editorRoot.setAttribute('role', 'dialog')
  editorRoot.setAttribute('aria-modal', 'false')
  editorRoot.setAttribute('aria-labelledby', 'hb-scene-popup-editor-title')
  editorRoot.setAttribute('aria-label', '情景弹窗设置')
  editorRoot.innerHTML =
    '<header class="hb-scene-popup-editor-header"><button type="button" data-scene-edit-action="back">← 返回控件属性</button><h2 id="hb-scene-popup-editor-title">情景弹窗设置</h2><span data-scene-editor-status></span><button type="button" data-scene-edit-action="undo" aria-label="撤销">撤销</button><button type="button" data-scene-edit-action="redo" aria-label="重做">重做</button><button type="button" data-scene-edit-action="preview">预览弹窗</button><button type="button" class="primary" data-scene-edit-action="save">保存</button></header>' +
    '<div class="hb-scene-popup-editor-layout"><aside class="hb-scene-popup-editor-list"><div class="hb-scene-popup-list-heading"><h3>情景列表</h3><span data-scene-count></span></div><div data-scene-items></div><button type="button" data-scene-edit-action="add">＋ 添加情景</button><div class="hb-scene-popup-list-actions"><button type="button" data-scene-edit-action="up" aria-label="上移情景">↑</button><button type="button" data-scene-edit-action="down" aria-label="下移情景">↓</button><button type="button" data-scene-edit-action="remove">删除</button></div></aside><main class="hb-scene-popup-editor-preview"><span>弹窗预览</span><div class="hb-scene-popup-editor-stage"></div></main><aside class="hb-scene-popup-editor-properties" aria-label="情景项属性"></aside></div>'

  const sceneItemListElement = editorRoot.querySelector<HTMLElement>('[data-scene-items]')!
  const scenePropertiesElement = editorRoot.querySelector<HTMLElement>('.hb-scene-popup-editor-properties')!
  scenePropertiesElement.classList.add('inspector-form')
  const sceneStageElement = editorRoot.querySelector<HTMLElement>('.hb-scene-popup-editor-stage')!

  let selectedItemId = scenePopupItems(scenePopupEditorHost.getOwner())[0]?.id || ''
  let currentPage = 0
  let popupPreviewView: any = null
  let isClosed = false
  let draftOwner: any = null
  const lastWrittenValues: Record<string, string> = {}
  let lastPopupTitle = ''

  const getOwner = () => scenePopupEditorHost.getOwner()
  const findSelectedItem = () => scenePopupItems(getOwner()).find((popupItem: any) => popupItem.id === selectedItemId)
  const findActionButton = (action: string) =>
    editorRoot.querySelector<HTMLButtonElement>('[data-scene-edit-action="' + action + '"]')!
  const reportError = (error: any) => scenePopupEditorHost.onError?.(error)
  const commitChange = (mutator: (owner: any) => void): Promise<any> =>
    Promise.resolve(scenePopupEditorHost.change(mutator))
      .then(() => {
        draftOwner = null
        isClosed || refreshEditor()
      })
      .catch(reportError)

  const scriptActionsInspector = createScriptActionsInspector(scenePropertiesElement, {
    nameOf: (entityId: string) => scenePopupEditorHost.entityName(entityId),
    pick: (triggerButton: HTMLButtonElement, trigger: string) => {
      const targetItem = findSelectedItem()
      if (!targetItem || !scenePopupEditorHost.pickGesture) return
      const itemIdAtClick = targetItem.id
      scenePopupEditorHost.pickGesture(triggerButton, trigger, targetItem, (nextTarget: any) => {
        if (isClosed || selectedItemId !== itemIdAtClick || !getOwner()) return
        commitChange((owner: any) => {
          const nextItem = scenePopupItems(owner).find((popupItem: any) => popupItem.id === itemIdAtClick)
          nextItem && setGestureTarget(nextItem, trigger, nextTarget)
        })
      })
    },
  })

  /** 预览卡片按容器尺寸等比缩放，避免 420×442 的固定版式溢出错位。 */
  function fitPopupPreviewScale() {
    if (!popupPreviewView || !sceneStageElement.clientWidth || !sceneStageElement.clientHeight) return
    const popupScale = Math.min(
      1.6,
      Math.max(
        0.08,
        (sceneStageElement.clientWidth - 32) / SCENE_POPUP_LAYOUT.width,
        (sceneStageElement.clientHeight - 32) / SCENE_POPUP_LAYOUT.height,
      ),
    )
    popupPreviewView.card.style.transform = 'translate(-50%,-50%) scale(' + popupScale + ')'
    popupPreviewView.card.style.setProperty('--hb-scene-popup-scale', String(popupScale))
  }

  /** 重建中间预览（选中项与页码变化时调用）。 */
  function renderPopupPreview(owner = getOwner()) {
    popupPreviewView?.dispose()
    popupPreviewView = createScenePopupView({
      component: owner,
      editable: true,
      selectedId: selectedItemId,
      page: currentPage,
      context: { states: scenePopupEditorHost.states() },
      sceneStyle: scenePopupEditorHost.sceneStyle(),
      onSelect: (pickedItemId: string) => {
        selectedItemId = pickedItemId
        draftOwner = null
        refreshEditor()
      },
      onPageChange: (pickedPage: number, firstItemId: string) => {
        currentPage = pickedPage
        firstItemId && (selectedItemId = firstItemId)
        draftOwner = null
        refreshEditor()
      },
    })
    sceneStageElement.append(popupPreviewView.card)
    fitPopupPreviewScale()
  }

  /** 属性默认值随主题走：暗色主题给浅色描边，暖木主题给深色描边。 */
  function defaultColorFor(propertyKey: string, _controlType: string, warmWood: boolean) {
    if (propertyKey === 'secondaryColor') return warmWood ? '#777a70' : '#85929b'
    if (propertyKey === 'iconColor') return warmWood ? '#74796b' : '#c5cfd6'
    return warmWood ? '#3d3b35' : '#f4f5f6'
  }

  function propertyValue(popupItem: any, propertyKey: string, controlType: string) {
    const warmWood = scenePopupEditorHost.sceneStyle() === 'warm-wood'
    const fallback = defaultColorFor(propertyKey, controlType, warmWood)
    const rawValue = popupItem.properties[propertyKey] ?? (SCENE_POPUP_FORM_DEFAULTS as any)[propertyKey]
    return String(controlType === 'color' ? rawValue || fallback : String(rawValue ?? ''))
  }

  const propertyFieldHtml = (
    popupItem: any,
    [propertyKey, propertyLabel, controlType, minimum, maximum, step]: readonly [
      string,
      string,
      string,
      number?,
      number?,
      number?,
    ],
  ) =>
    '<label class="' +
    (controlType === 'text' ? 'wide' : '') +
    '">' +
    propertyLabel +
    '<input type="' +
    controlType +
    '" data-scene-property="' +
    propertyKey +
    '" value="' +
    escapeHtml(propertyValue(popupItem, propertyKey, controlType)) +
    '" ' +
    (controlType === 'number'
      ? 'min="' + minimum + '" max="' + maximum + '" step="' + (step || 1) + '"'
      : controlType === 'text'
        ? 'maxlength="128"'
        : '') +
    '></label>'

  /** 只刷新值、不重建 DOM，避免编辑时输入框失焦。 */
  function syncPropertyValues(owner: any, popupItem: any) {
    const nextTitle = owner.properties.popupTitle ?? scenePopupTitle(owner)
    if (nextTitle !== lastPopupTitle) {
      const titleInput = scenePropertiesElement.querySelector<HTMLInputElement>('[data-scene-popup-title]')
      titleInput && (titleInput.value = nextTitle)
    }
    lastPopupTitle = nextTitle
    for (const fieldElement of scenePropertiesElement.querySelectorAll<HTMLInputElement>('[data-scene-property]')) {
      const propertyKey = fieldElement.dataset.sceneProperty!
      const nextValue = propertyValue(popupItem, propertyKey, fieldElement.type)
      lastWrittenValues[propertyKey] !== nextValue && (fieldElement.value = nextValue)
      lastWrittenValues[propertyKey] = nextValue
    }
    ;(scenePropertiesElement.querySelector('h2')! as HTMLElement).textContent =
      popupItem.properties.mainText || '未命名情景'
    ;(scenePropertiesElement.querySelector('[data-scene-edit-action="entity"]')! as HTMLElement).textContent =
      scenePopupEditorHost.entityName(popupItem.bindings?.entity?.entityId) || '不使用实体'
    ;(scenePropertiesElement.querySelector('[data-scene-edit-action="icon"]')! as HTMLElement).textContent =
      popupItem.properties.icon || '不使用图标'
    syncSceneModeState(popupItem)
    scriptActionsInspector(popupItem)
    scenePopupEditorHost.syncControls?.(scenePropertiesElement)
  }

  /** 控制模式按钮按实体能力禁用，并同步提示文案（与上游 `wC` / `EC` / `Lg` 同口径）。 */
  function syncSceneModeState(popupItem: any) {
    if (!popupItem) return
    const boundEntityId = popupItem.bindings?.entity?.entityId || '',
      entityState = scenePopupEditorHost.states().get(boundEntityId),
      resolvedMode = resolveSceneControlMode(popupItem.properties.controlMode, boundEntityId),
      availableModes = sceneModes(boundEntityId, entityState)
    for (const modeButton of scenePropertiesElement.querySelectorAll<HTMLButtonElement>('[data-scene-mode]')) {
      modeButton.disabled = !availableModes.includes(modeButton.dataset.sceneMode as any)
      const isActive = modeButton.dataset.sceneMode === resolvedMode
      modeButton.classList.toggle('active', isActive)
      modeButton.setAttribute('aria-pressed', String(isActive))
    }
    const hintElement = scenePropertiesElement.querySelector<HTMLElement>('.scene-mode-hint')
    hintElement && (hintElement.textContent = sceneModeHint(boundEntityId, resolvedMode, entityState))
  }

  /** 渲染右侧属性面板；同一项的重复调用只同步值。 */
  function renderProperties(owner: any, popupItem: any) {
    if (popupItem && scenePropertiesElement.dataset.scenePropertyItem === popupItem.id) {
      syncPropertyValues(owner, popupItem)
      return
    }
    const focusedElement = scenePropertiesElement.querySelector(':focus') as HTMLInputElement | null
    const focusedProperty = focusedElement?.dataset?.sceneProperty
    const savedSelection =
      focusedElement?.type === 'text' ? [focusedElement.selectionStart, focusedElement.selectionEnd] : null
    scenePropertiesElement.innerHTML =
      '<label class="hb-scene-popup-title-field">弹窗标题<input data-scene-popup-title maxlength="128" value="' +
      escapeHtml(owner.properties.popupTitle ?? scenePopupTitle(owner)) +
      '"></label>'
    scenePropertiesElement.dataset.scenePropertyItem = popupItem?.id || ''
    for (const key of Object.keys(lastWrittenValues)) delete lastWrittenValues[key]
    lastPopupTitle = owner.properties.popupTitle ?? scenePopupTitle(owner)
    if (!popupItem) {
      scenePropertiesElement.insertAdjacentHTML(
        'beforeend',
        '<p class="hb-scene-popup-editor-empty">添加情景后，在这里设置其属性。</p>',
      )
      scriptActionsInspector(null)
      return
    }
    const resolvedMode = resolveSceneControlMode(
      popupItem.properties.controlMode,
      popupItem.bindings?.entity?.entityId || '',
    )
    scenePropertiesElement.insertAdjacentHTML(
      'beforeend',
      '<h2>' +
        escapeHtml(popupItem.properties.mainText || '未命名情景') +
        '</h2><section class="inspector-section"><h3>基础</h3><label>备注<input data-scene-property="label" value="' +
        escapeHtml(popupItem.properties.label) +
        '" maxlength="128"></label><label>绑定实体<button type="button" class="inspector-picker-button" data-scene-edit-action="entity">' +
        escapeHtml(scenePopupEditorHost.entityName(popupItem.bindings?.entity?.entityId) || '不使用实体') +
        '</button></label></section>' +
        '<section class="inspector-section"><h3>控制模式</h3><div class="navigation-segmented-options" role="group" aria-label="控制模式">' +
        '<button type="button" data-scene-mode="switch" aria-pressed="' +
        String(resolvedMode === 'switch') +
        '" class="' +
        (resolvedMode === 'switch' ? 'active' : '') +
        '">开关模式</button>' +
        '<button type="button" data-scene-mode="scene" aria-pressed="' +
        String(resolvedMode !== 'switch') +
        '" class="' +
        (resolvedMode !== 'switch' ? 'active' : '') +
        '">情景模式</button></div>' +
        '<p class="scene-mode-hint">' +
        (resolvedMode === 'switch' ? '点击切换，状态跟随设备。' : '点击执行，短暂反馈后恢复。') +
        '</p><label>触发动画<select data-scene-property="activationAnimation"><option value="spring" ' +
        (popupItem.properties.activationAnimation !== 'none' ? 'selected' : '') +
        '>轻弹</option><option value="none" ' +
        (popupItem.properties.activationAnimation === 'none' ? 'selected' : '') +
        '>无</option></select></label></section>' +
        '<section class="inspector-section"><h3>文字</h3><div class="inspector-grid two-columns">' +
        SCENE_PROPERTY_FIELDS.map((fieldDefinition) => propertyFieldHtml(popupItem, fieldDefinition)).join('') +
        '</div></section><section class="inspector-section"><h3>图标</h3><label>选择 MDI 图标<button type="button" class="inspector-picker-button" data-scene-edit-action="icon">' +
        escapeHtml(popupItem.properties.icon || '不使用图标') +
        '</button></label><div class="inspector-grid two-columns">' +
        propertyFieldHtml(popupItem, ['iconColor', '颜色', 'color']) +
        propertyFieldHtml(popupItem, ['iconSize', '大小', 'number', 1, 500]) +
        '</div></section>',
    )
    scenePopupEditorHost.enhance?.(scenePropertiesElement)
    syncPropertyValues(owner, popupItem)
    if (focusedProperty) {
      const nextFocusElement = scenePropertiesElement.querySelector<HTMLInputElement>(
        '[data-scene-property="' + focusedProperty + '"]',
      )
      nextFocusElement?.focus({ preventScroll: true })
      nextFocusElement?.type === 'text' &&
        savedSelection &&
        nextFocusElement.setSelectionRange(savedSelection[0] ?? 0, savedSelection[1] ?? 0)
    }
  }

  function refreshToolbar() {
    if (isClosed) return
    const toolbarStatus = scenePopupEditorHost.status()
    editorRoot.querySelector<HTMLElement>('[data-scene-editor-status]')!.textContent = toolbarStatus.dirty
      ? '未保存'
      : '已保存'
    findActionButton('undo').disabled = !toolbarStatus.canUndo
    findActionButton('redo').disabled = !toolbarStatus.canRedo
    findActionButton('save').disabled = !toolbarStatus.canSave
  }

  /** 全量刷新：校验归属、修正选中项、重排列表、重画预览与属性面板。 */
  function refreshEditor() {
    if (isClosed) return
    const owner = getOwner()
    if (!owner || !scenePopupEnabled(owner)) {
      closeEditor()
      return
    }
    const popupItems = scenePopupItems(owner)
    popupItems.some((popupItem: any) => popupItem.id === selectedItemId) || (selectedItemId = popupItems[0]?.id || '')
    const selectedIndex = popupItems.findIndex((popupItem: any) => popupItem.id === selectedItemId)
    currentPage = Math.max(0, Math.floor(selectedIndex / SCENE_POPUP_LAYOUT.pageSize))
    editorRoot.querySelector<HTMLElement>('[data-scene-count]')!.textContent = popupItems.length + ' 项'
    sceneItemListElement.replaceChildren()
    for (const popupItem of popupItems) {
      const listItemElement = editorDocument.createElement('button')
      listItemElement.type = 'button'
      listItemElement.dataset.sceneSelect = popupItem.id
      listItemElement.className = 'hb-scene-popup-list-item'
      listItemElement.setAttribute('aria-pressed', String(popupItem.id === selectedItemId))
      listItemElement.textContent = popupItem.properties.mainText || '未命名情景'
      sceneItemListElement.append(listItemElement)
    }
    findActionButton('add').disabled = popupItems.length >= SCENE_POPUP_LAYOUT.maxItems
    findActionButton('up').disabled = selectedIndex <= 0
    findActionButton('down').disabled = selectedIndex < 0 || selectedIndex === popupItems.length - 1
    findActionButton('remove').disabled = selectedIndex < 0
    renderProperties(owner, popupItems[selectedIndex])
    renderPopupPreview(draftOwner || owner)
    refreshToolbar()
  }

  function closeEditor() {
    if (isClosed) return
    isClosed = true
    resizeObserver.disconnect()
    popupPreviewView?.dispose()
    editorRoot.remove()
    scenePopupEditorHost.host.classList.remove('hb-scene-popup-editor-host')
    scenePopupEditorHost.onClose?.()
  }

  editorRoot.addEventListener('click', (clickEvent: any) => {
    clickEvent.stopPropagation()
    const clickedItem = clickEvent.target.closest('[data-scene-select]')
    if (clickedItem) {
      selectedItemId = clickedItem.dataset.sceneSelect
      draftOwner = null
      refreshEditor()
      return
    }
    const clickedMode = clickEvent.target.closest('[data-scene-mode]')
    const clickedAction = clickEvent.target.closest('[data-scene-edit-action]')?.dataset.sceneEditAction
    const ownerIdAtClick = selectedItemId
    if (clickedMode) {
      commitChange((owner: any) => {
        const targetItem = scenePopupItems(owner).find((popupItem: any) => popupItem.id === ownerIdAtClick)
        targetItem && (targetItem.properties.controlMode = clickedMode.dataset.sceneMode)
      })
      return
    }
    if (!clickedAction) return
    if (clickedAction === 'back') {
      closeEditor()
      return
    }
    if (['undo', 'redo', 'save'].includes(clickedAction)) {
      Promise.resolve((scenePopupEditorHost as any)[clickedAction]())
        .then(() => refreshToolbar())
        .catch(reportError)
      return
    }
    if (clickedAction === 'preview') {
      scenePopupEditorHost.preview()
      return
    }
    if (clickedAction === 'entity' || clickedAction === 'icon') {
      const targetItem = findSelectedItem()
      if (!targetItem) return
      const triggerButton = clickEvent.target.closest('button')
      const pickHandler = (pickedValue: string) => {
        if (isClosed || selectedItemId !== ownerIdAtClick || !getOwner()) return
        commitChange((owner: any) => {
          const nextItem = scenePopupItems(owner).find((popupItem: any) => popupItem.id === ownerIdAtClick)
          if (!nextItem) return
          if (clickedAction === 'icon') nextItem.properties.icon = pickedValue
          else {
            nextItem.bindings = { ...(nextItem.bindings || {}) }
            pickedValue ? (nextItem.bindings.entity = { entityId: pickedValue }) : delete nextItem.bindings.entity
          }
        })
      }
      clickedAction === 'entity'
        ? scenePopupEditorHost.pickEntity(triggerButton, targetItem, pickHandler)
        : scenePopupEditorHost.pickIcon(triggerButton, targetItem, pickHandler)
      return
    }
    const newItem = clickedAction === 'add' ? createScenePopupItem('scene-' + randomUUID()) : null
    newItem && (selectedItemId = newItem.id)
    commitChange((owner: any) => {
      const popupItems = scenePopupItems(owner)
      const ownerIndex = popupItems.findIndex((popupItem: any) => popupItem.id === ownerIdAtClick)
      if (newItem && popupItems.length < SCENE_POPUP_LAYOUT.maxItems) popupItems.push(newItem)
      else if (clickedAction === 'remove' && ownerIndex >= 0) popupItems.splice(ownerIndex, 1)
      else if (['up', 'down'].includes(clickedAction)) {
        const targetIndex = ownerIndex + (clickedAction === 'up' ? -1 : 1)
        ownerIndex >= 0 &&
          targetIndex >= 0 &&
          targetIndex < popupItems.length &&
          ([popupItems[ownerIndex], popupItems[targetIndex]] = [popupItems[targetIndex], popupItems[ownerIndex]])
      }
      owner.properties.popupItems = popupItems
    })
  })

  /** number 输入按 min/max 夹取；其余原样返回。 */
  const coercedInputValue = (inputElement: any) =>
    inputElement.type === 'number'
      ? Math.max(Number(inputElement.min), Math.min(Number(inputElement.max), Number(inputElement.value) || 0))
      : inputElement.value

  editorRoot.addEventListener('input', (inputEvent: any) => {
    const inputElement = inputEvent.target
    const propertyKey = inputElement.dataset.sceneProperty
    if (!propertyKey || !getOwner()) return
    draftOwner = structuredClone(getOwner())
    const draftItem = scenePopupItems(draftOwner).find((popupItem: any) => popupItem.id === selectedItemId)
    draftItem && (draftItem.properties[propertyKey] = coercedInputValue(inputElement))
    renderPopupPreview(draftOwner)
  })

  editorRoot.addEventListener('change', (changeEvent: any) => {
    const changeTarget = changeEvent.target
    const propertyKey = changeTarget.dataset.sceneProperty
    const ownerIdAtChange = selectedItemId
    if (changeTarget.hasAttribute('data-scene-popup-title')) {
      commitChange((owner: any) => {
        owner.properties.popupTitle = changeTarget.value
      })
      return
    }
    if (!propertyKey) return
    const nextValue = coercedInputValue(changeTarget)
    commitChange((owner: any) => {
      const targetItem = scenePopupItems(owner).find((popupItem: any) => popupItem.id === ownerIdAtChange)
      targetItem && (targetItem.properties[propertyKey] = nextValue)
    })
  })

  editorRoot.addEventListener('keydown', (keyboardEvent: any) => {
    keyboardEvent.stopPropagation()
    keyboardEvent.key === 'Escape' &&
      (keyboardEvent.preventDefault(), (document.activeElement as any)?.blur?.(), closeEditor())
    ;(keyboardEvent.metaKey || keyboardEvent.ctrlKey) &&
      String(keyboardEvent.key || '').toLowerCase() === 's' &&
      (keyboardEvent.preventDefault(),
      (document.activeElement as any)?.blur?.(),
      Promise.resolve(scenePopupEditorHost.save()).catch(reportError))
    ;(keyboardEvent.metaKey || keyboardEvent.ctrlKey) &&
      String(keyboardEvent.key || '').toLowerCase() === 'z' &&
      !(keyboardEvent.target instanceof Element && keyboardEvent.target.closest('input,textarea')) &&
      (keyboardEvent.preventDefault(),
      Promise.resolve((scenePopupEditorHost as any)[keyboardEvent.shiftKey ? 'redo' : 'undo']()).catch(reportError))
  })

  const resizeObserver = new ResizeObserver(fitPopupPreviewScale)
  resizeObserver.observe(sceneStageElement)

  scenePopupEditorHost.host.classList.add('hb-scene-popup-editor-host')
  scenePopupEditorHost.host.append(editorRoot)
  refreshEditor()
  findActionButton('back').focus({ preventScroll: true })

  return {
    root: editorRoot,
    refresh: refreshEditor,
    refreshStatus: refreshToolbar,
    close: closeEditor,
    syncStates() {
      for (const sceneEntityId of new Set(
        scenePopupItems(getOwner())
          .map((popupItem: any) => popupItem.bindings?.entity?.entityId)
          .filter(Boolean),
      ))
        popupPreviewView?.syncState(
          sceneEntityId,
          scenePopupEditorHost.states().get(sceneEntityId) || { state: 'unavailable' },
        )
      const selectedSceneItem = findSelectedItem()
      if (selectedSceneItem && scenePropertiesElement.dataset.scenePropertyItem === selectedSceneItem.id) {
        syncSceneModeState(selectedSceneItem)
      }
    },
    setPreviewing(isPreviewing: boolean) {
      // 只隐藏编辑器本体。宿主是 `<main class="editor-shell">`，预览弹窗挂在它的子节点（`#editor-canvas` 的 dialog layer）里，跟着一起 `hidden` 会把弹窗本身也藏掉—— `setPreviewing` 同样只切编辑器根节点。
      isClosed ||
        ((editorRoot.hidden = isPreviewing), isPreviewing || findActionButton('preview').focus({ preventScroll: true }))
    },
  }
}

/** 依赖袋（宿主 `bootEditor` 作用域）：**每次调用现取**的普通对象，等价于闭包读值。本族切片只读不写（外层写入 0），所以不需要 getter / state 袋；宿主侧每个函数一个同名薄转发器，调用点零改写（函数声明保持提升语义）。 */
interface TitleButtonMenuDeps {
  customSelectsBySelectElement: any
  imageAssetFolderSelectElement: any
  ibeAssetFolderElement: any
  imageAssetFolder: any
  effectAssetFolder: any
  canDeleteAssetFolder: any
  closeCustomSelect: any
  positionCustomSelectMenu: any
  closeProjectMenu: any
  value: any
  openCustomSelect: any
  requestDeleteAssetFolder: any
  ensureIconListPaginationState: any
  effectVariantUrlState: any
  requestJson: any
  ICON_PAGE_SIZE: any
  createIconPickerClearOptionState: any
}

/** 字体下拉：字体名可能很长，包一层可悬停滚动预览的省略号文本。 */
function wrapFontChoiceName(host: HTMLElement) {
  const name = domElement(document, 'span', 'dashboard-font-choice-name', host.textContent)
  name.dataset.overflowScrollPreview = 'true'
  name.dataset.overflowScrollFocus = 'true'
  host.dataset.overflowScrollPreviewRow = 'true'
  host.replaceChildren(name)
}

const EMPTY_SELECT_LABELS: Record<string, string> = {
  'project-select': '暂无仪表盘',
  'popup-select': '暂无组合弹窗',
  'image-asset-folder': '暂无图片文件夹',
}

function createDefaultMarker() {
  const marker = domElement(document, 'span', 'custom-select-default-marker')
  marker.setAttribute('aria-hidden', 'true')
  marker.append(createUiIcon(document, 'star'))
  return marker
}

export function loadNavigationIconOptionsCore(deps: TitleButtonMenuDeps, loadTitleButtonIconOptionsElement: any) {
  const pickLightStatisticsEntity = deps.customSelectsBySelectElement.get(loadTitleButtonIconOptionsElement)
  if (!pickLightStatisticsEntity) return
  const element = loadTitleButtonIconOptionsElement.selectedOptions[0],
    popupEntityDisplayName =
      loadTitleButtonIconOptionsElement.id === 'page-select' && element?.dataset.defaultPage === 'true'
  pickLightStatisticsEntity.button.textContent =
    element?.textContent || EMPTY_SELECT_LABELS[loadTitleButtonIconOptionsElement.id] || '暂无页面'
  pickLightStatisticsEntity.button.disabled = loadTitleButtonIconOptionsElement.disabled
  const isFontSelect = !!loadTitleButtonIconOptionsElement.dataset.fontRole
  if (isFontSelect) wrapFontChoiceName(pickLightStatisticsEntity.button)
  if (popupEntityDisplayName) pickLightStatisticsEntity.button.prepend(createDefaultMarker())
  const positionEntityPickerMenu =
      loadTitleButtonIconOptionsElement === deps.imageAssetFolderSelectElement
        ? 'image'
        : loadTitleButtonIconOptionsElement === deps.ibeAssetFolderElement
          ? 'ibe'
          : '',
    Zt2 =
      positionEntityPickerMenu === 'image'
        ? deps.imageAssetFolder
        : positionEntityPickerMenu === 'ibe'
          ? deps.effectAssetFolder
          : ''
  pickLightStatisticsEntity.menu.replaceChildren(
    ...[...loadTitleButtonIconOptionsElement.options].map((positionIconButtonEffectIconMenu) => {
      const positionIconButtonIconMenu = document.createElement('button')
      if (
        ((positionIconButtonIconMenu.type = 'button'),
        (positionIconButtonIconMenu.className = 'custom-select-option'),
        (positionIconButtonIconMenu.dataset.value = positionIconButtonEffectIconMenu.value),
        loadTitleButtonIconOptionsElement.id === 'page-select' &&
          positionIconButtonEffectIconMenu.dataset.defaultPage === 'true')
      ) {
        const positionLightStatisticsEntityMenu = document.createElement('span')
        ;(positionLightStatisticsEntityMenu.textContent = positionIconButtonEffectIconMenu.textContent),
          positionIconButtonIconMenu.append(createDefaultMarker(), positionLightStatisticsEntityMenu)
      } else {
        positionIconButtonIconMenu.textContent = positionIconButtonEffectIconMenu.textContent
        if (isFontSelect) wrapFontChoiceName(positionIconButtonIconMenu)
      }
      if (
        (positionIconButtonIconMenu.classList.toggle(
          'active',
          positionIconButtonEffectIconMenu.value === loadTitleButtonIconOptionsElement.value,
        ),
        (positionIconButtonIconMenu.disabled = positionIconButtonEffectIconMenu.disabled),
        !positionEntityPickerMenu || !deps.canDeleteAssetFolder(Zt2, positionIconButtonEffectIconMenu.value))
      )
        return positionIconButtonIconMenu
      const positionLightStatisticsIconMenu = domElement(document, 'div', 'custom-select-option-row')
      const positionNavigationIconMenu = document.createElement('button')
      return (
        (positionNavigationIconMenu.type = 'button'),
        (positionNavigationIconMenu.className = 'custom-select-option-delete'),
        (positionNavigationIconMenu.dataset.deleteStudio3dFolder = positionIconButtonEffectIconMenu.value),
        (positionNavigationIconMenu.dataset.assetFolderKind = positionEntityPickerMenu),
        (positionNavigationIconMenu.title = '删除 ' + positionIconButtonEffectIconMenu.textContent),
        positionNavigationIconMenu.setAttribute(
          'aria-label',
          '删除自动导图文件夹 ' + positionIconButtonEffectIconMenu.textContent,
        ),
        (positionNavigationIconMenu.textContent = '×'),
        positionLightStatisticsIconMenu.append(positionIconButtonIconMenu, positionNavigationIconMenu),
        positionLightStatisticsIconMenu
      )
    }),
  )
  loadTitleButtonIconOptionsElement.disabled
    ? deps.closeCustomSelect(pickLightStatisticsEntity)
    : pickLightStatisticsEntity.menu.hidden ||
      window.requestAnimationFrame(() => deps.positionCustomSelectMenu(pickLightStatisticsEntity))
}

export function positionTitleButtonIconMenuCore(deps: TitleButtonMenuDeps, registerOverflowPreviewRow: any) {
  if (
    !registerOverflowPreviewRow ||
    deps.customSelectsBySelectElement.has(registerOverflowPreviewRow) ||
    registerOverflowPreviewRow.dataset.nativeSelect === 'true' ||
    // 已被别的装饰器（如 runtime 的 select-controls / 户型的 studio-select）接管：再套一层会渲染出两个下拉框。
    registerOverflowPreviewRow.classList.contains('native-select-control') ||
    registerOverflowPreviewRow.closest(
      '.custom-select, .i3d-select, .studio-select, .studio-chrome-root, hb-choice, .i3d-climate-picker',
    )
  )
    return
  const removeLightStatisticsEntityElement = document.createElement('span')
  removeLightStatisticsEntityElement.className = 'custom-select'
  registerOverflowPreviewRow.before(removeLightStatisticsEntityElement)
  removeLightStatisticsEntityElement.append(registerOverflowPreviewRow)
  registerOverflowPreviewRow.classList.add('native-select-control')
  const renderEntityPickerOptionsElement = document.createElement('button')
  renderEntityPickerOptionsElement.type = 'button'
  renderEntityPickerOptionsElement.className = 'custom-select-button'
  renderEntityPickerOptionsElement.setAttribute(
    'aria-label',
    registerOverflowPreviewRow.getAttribute('aria-label') || '打开选择菜单',
  )
  renderEntityPickerOptionsElement.setAttribute('aria-haspopup', 'listbox')
  renderEntityPickerOptionsElement.setAttribute('aria-expanded', 'false')
  removeLightStatisticsEntityElement.append(renderEntityPickerOptionsElement)
  const renderLightStatisticsEntitiesElement = document.createElement('div')
  renderLightStatisticsEntitiesElement.className = 'custom-select-menu'
  renderLightStatisticsEntitiesElement.dataset.selectId = registerOverflowPreviewRow.id
  renderLightStatisticsEntitiesElement.setAttribute('role', 'listbox')
  renderLightStatisticsEntitiesElement.hidden = true
  ;(registerOverflowPreviewRow.closest('dialog') || document.body).append(renderLightStatisticsEntitiesElement)
  const options: {
    select: HTMLElement
    wrapper: HTMLElement
    button: HTMLElement
    menu: HTMLElement
    observer?: MutationObserver
  } = {
    select: registerOverflowPreviewRow,
    wrapper: removeLightStatisticsEntityElement,
    button: renderEntityPickerOptionsElement,
    menu: renderLightStatisticsEntitiesElement,
  }
  deps.customSelectsBySelectElement.set(registerOverflowPreviewRow, options)
  loadNavigationIconOptionsCore(deps, registerOverflowPreviewRow)
  renderEntityPickerOptionsElement.addEventListener('click', () => {
    const hidden = renderLightStatisticsEntitiesElement.hidden
    deps.closeCustomSelect(),
      deps.closeProjectMenu(),
      deps.value(),
      hidden &&
        (loadNavigationIconOptionsCore(deps, registerOverflowPreviewRow),
        (renderLightStatisticsEntitiesElement.hidden = false),
        renderEntityPickerOptionsElement.setAttribute('aria-expanded', 'true'),
        (deps.openCustomSelect = options),
        window.requestAnimationFrame(() => deps.positionCustomSelectMenu(options)))
  })
  renderLightStatisticsEntitiesElement.addEventListener('click', (renderLightStatisticsEntityOptions) => {
    const closest = (renderLightStatisticsEntityOptions.target as Element).closest<HTMLElement>(
      '[data-delete-studio3d-folder]',
    )
    if (closest) {
      renderLightStatisticsEntityOptions.preventDefault(),
        renderLightStatisticsEntityOptions.stopPropagation(),
        deps.requestDeleteAssetFolder(closest.dataset.assetFolderKind, closest.dataset.deleteStudio3dFolder)
      return
    }
    const renderPopupModuleEntityOptionsElement = (
      renderLightStatisticsEntityOptions.target as Element
    ).closest<HTMLButtonElement>('.custom-select-option')
    if (!renderPopupModuleEntityOptionsElement || renderPopupModuleEntityOptionsElement.disabled) return
    const resetLightStatisticsPicker = registerOverflowPreviewRow.value
    ;(registerOverflowPreviewRow.value = renderPopupModuleEntityOptionsElement.dataset.value),
      loadNavigationIconOptionsCore(deps, registerOverflowPreviewRow),
      deps.closeCustomSelect(options),
      registerOverflowPreviewRow.value !== resetLightStatisticsPicker &&
        registerOverflowPreviewRow.dispatchEvent(
          new Event('change', {
            bubbles: true,
          }),
        )
  })
  registerOverflowPreviewRow.addEventListener('change', () =>
    loadNavigationIconOptionsCore(deps, registerOverflowPreviewRow),
  )
  options.observer = new MutationObserver(() => loadNavigationIconOptionsCore(deps, registerOverflowPreviewRow))
  options.observer.observe(registerOverflowPreviewRow, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ['disabled', 'label', 'selected'],
  })
}

export function stopHoverScrollCore(deps: TitleButtonMenuDeps, syncEntityPickerValue: any) {
  positionTitleButtonIconMenuCore(deps, syncEntityPickerValue)
  syncEntityPickerValue.tabIndex = -1
  const syncCustomSelect = deps.customSelectsBySelectElement.get(syncEntityPickerValue),
    { button: syncPopupModuleDeviceTypeElement, menu: syncPopupModuleEntityButton } = syncCustomSelect
  return {
    sync: () => loadNavigationIconOptionsCore(deps, syncEntityPickerValue),
    keydown(bindEntityPicker: any) {
      if (bindEntityPicker.key === 'Escape' && !syncPopupModuleEntityButton.hidden)
        return (
          bindEntityPicker.preventDefault(),
          deps.closeCustomSelect(syncCustomSelect),
          syncPopupModuleDeviceTypeElement.focus(),
          true
        )
      const contains = syncPopupModuleDeviceTypeElement.contains(bindEntityPicker.target),
        contains2 = syncPopupModuleEntityButton.contains(bindEntityPicker.target)
      if (!(contains || contains2) || !['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(bindEntityPicker.key))
        return false
      bindEntityPicker.preventDefault()
      syncPopupModuleEntityButton.hidden && syncPopupModuleDeviceTypeElement.click()
      const list = [...syncPopupModuleEntityButton.querySelectorAll('.custom-select-option:not(:disabled)')]
      let indexOf = list.indexOf(document.activeElement)
      return (
        bindEntityPicker.key === 'Home'
          ? (indexOf = 0)
          : bindEntityPicker.key === 'End'
            ? (indexOf = list.length - 1)
            : contains
              ? (indexOf = Math.max(
                  0,
                  list.findIndex((openEditorPickerDialog) => openEditorPickerDialog.classList.contains('active')),
                ))
              : (indexOf = (indexOf + (bindEntityPicker.key === 'ArrowDown' ? 1 : -1) + list.length) % list.length),
        list[indexOf]?.focus(),
        true
      )
    },
    destroy() {
      deps.closeCustomSelect(syncCustomSelect)
      syncCustomSelect.observer.disconnect()
      syncPopupModuleEntityButton.remove()
      deps.customSelectsBySelectElement.delete(syncEntityPickerValue)
    },
  }
}

export async function iconTooltipElementValueCore(
  deps: TitleButtonMenuDeps,
  {
    optionsElement: iconTooltipElementCard,
    query: iconTooltipElementConfig = '',
    currentIcon: iconTooltipElementRef = '',
    clearLabel: iconTooltipElementEntry = '不使用图标',
    datasetKey: iconTooltipElementRecord = 'iconName',
    append: iconTooltipElementName = false,
  }: any,
) {
  const iconTooltipElementKey = String(iconTooltipElementConfig || '').trim(),
    sL2 = deps.ensureIconListPaginationState(iconTooltipElementCard)
  if (!iconTooltipElementName || sL2.query !== iconTooltipElementKey) {
    sL2.query = iconTooltipElementKey
    sL2.offset = 0
    sL2.total = 0
    sL2.loading = false
    sL2.complete = false
    sL2.generation += 1
    const iconTooltipElementBar = document.createElement('div')
    iconTooltipElementBar.className = 'navigation-icon-load-state'
    iconTooltipElementBar.textContent = '正在加载图标…'
    iconTooltipElementCard.replaceChildren(
      deps.effectVariantUrlState(iconTooltipElementRef, iconTooltipElementEntry, iconTooltipElementRecord),
      iconTooltipElementBar,
    )
    iconTooltipElementCard.scrollTop = 0
  }
  if (sL2.loading || sL2.complete) return
  const generation = sL2.generation,
    iconTooltipElementPath = iconTooltipElementCard.querySelector('.navigation-icon-load-state')
  sL2.loading = true
  iconTooltipElementPath && (iconTooltipElementPath.textContent = sL2.offset ? '正在加载更多图标…' : '正在加载图标…')
  try {
    const iconTooltipElementText = await deps.requestJson(
      '/icons?query=' + encodeURIComponent(sL2.query) + '&limit=' + deps.ICON_PAGE_SIZE + '&offset=' + sL2.offset,
    )
    if (generation !== sL2.generation) return
    const availableItems = iconTooltipElementText.items || [],
      mappedItemsIndex = availableItems.map((mappedItemsTotal: any) =>
        deps.createIconPickerClearOptionState(mappedItemsTotal, iconTooltipElementRef, iconTooltipElementRecord),
      )
    iconTooltipElementPath && mappedItemsIndex.length && iconTooltipElementPath.before(...mappedItemsIndex)
    sL2.offset += availableItems.length
    sL2.total = Math.max(Number(iconTooltipElementText.total) || 0, sL2.offset)
    sL2.complete = !availableItems.length || sL2.offset >= sL2.total
    sL2.loading = false
    iconTooltipElementPath &&
      (iconTooltipElementPath.textContent = sL2.total
        ? sL2.complete
          ? '已显示全部 ' + sL2.total + ' 个图标'
          : '已加载 ' + sL2.offset + ' / ' + sL2.total + ' · 继续向下滚动'
        : '没有匹配的图标')
  } catch (caughtErrorState: any) {
    throw (
      generation === sL2.generation &&
        ((sL2.loading = false),
        iconTooltipElementPath && (iconTooltipElementPath.textContent = '图标加载失败，请稍后重试')),
      caughtErrorState
    )
  }
}
