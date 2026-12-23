import { resolvePageBehavior } from './presets'
import { performanceWarnings, confirmPerformanceWarning } from '@/studio/bridge/scene/performance-warning'
import { normalizeGroundReflection } from '@/studio/bridge/scene/reflection-settings'
import {
  requestInteraction3dAccess,
  getInteraction3dEditorView,
  waitInteraction3dEditorView,
  cancelOtherInteraction3dViews,
} from './bridge'
import type { Interaction3dEditorView } from './bridge'
import { createInteraction3dCover, updateInteraction3dCoverMessage } from './cover'
import { runtimeModuleUrl } from '../shared/util/asset-revision'
import { withRequestTimeout } from '../shared/util/request-timeout'
import {
  REPAIR_INSPECT_INTRO,
  repairResultMessage,
  REPAIR_RETRY_SAVE_MESSAGE,
  isInteraction3dSaveFailure,
} from '@/studio/platform/navigation/binding-repair'
import { isWarmSceneStyle, normalizeSceneStyle, SCENE_STYLES, warmBackgroundChoices } from '../shared/scene-styles'
import { describeCompatState, isCompatRestoreCoolingDown, requestCompatRestore } from './scene/gpu-compat-state'
import {
  FLOOR_CATEGORY_CHOICES,
  configuredModuleKinds,
  defaultFloorCategory,
  defaultOpeningFloor,
} from '@/studio/platform/navigation/defaults'
import {
  INTERACTION3D_LIGHTING_MODES,
  normalizeInteraction3dLightingMode,
  BACKGROUND_THEMES,
  normalizeBackgroundTheme,
} from './definition'
import type { DomControl } from '@/studio/shared/util/dom'
import { domElement } from '@/studio/shared/util/dom'
/** 分组图标的 SVG 根目录。故意写字面量而非 import runtime 常量，避免跨构建把 runtime 模块树拖进主应用产物。 */
const INSPECTOR_GROUP_ICON_ROOT = '/api/v1/icons/asset/'
import { syncHtmlRangeProgress } from '@/studio/shared/util/range-progress'
import { listMaterialThemes } from '@/studio/authoring/materials/material-theme-source'
import {
  boundWeatherEntityId as resolveBoundWeatherEntityId,
  weatherEntityLabel,
  weatherEntityState,
  WEATHER_PREVIEW_TIMEOUT_MS,
  WEATHER_PREVIEWS,
} from '@/studio/platform/weather-settings'
function interaction3dEntries(componentTree: any, pathSegments: any[] = [], entriesByPath = new Map()) {
  if (Array.isArray(componentTree))
    componentTree.forEach((arrayItem, arrayIndex) =>
      interaction3dEntries(
        arrayItem,
        [...pathSegments, String(arrayItem?.id ?? arrayItem?.path ?? arrayIndex)],
        entriesByPath,
      ),
    )
  else {
    if (componentTree && typeof componentTree == 'object') {
      if (componentTree.type === 'interaction3d')
        return (entriesByPath.set(JSON.stringify(pathSegments), componentTree), entriesByPath)
      for (const [propertyKey, propertyValue] of Object.entries(componentTree))
        interaction3dEntries(propertyValue, [...pathSegments, propertyKey], entriesByPath)
    }
  }
  return entriesByPath
}
function isDeepEqual(leftValue: any, rightValue: any): any {
  if (leftValue === rightValue) return true
  if (
    !leftValue ||
    !rightValue ||
    typeof leftValue != 'object' ||
    typeof rightValue != 'object' ||
    Array.isArray(leftValue) !== Array.isArray(rightValue)
  )
    return false
  const leftKeys = Object.keys(leftValue)
  return leftKeys.length !== Object.keys(rightValue).length
    ? false
    : leftKeys.every(
        (objectKey) => Object.hasOwn(rightValue, objectKey) && isDeepEqual(leftValue[objectKey], rightValue[objectKey]),
      )
}
function stripPositionZIndex(component: any) {
  if (!component) return null
  const { zIndex: strippedZIndex, ...remainingPosition } = component.position || {}
  return {
    ...component,
    position: remainingPosition,
  }
}
function changesInteraction3d(previousProject: any, nextProject: any) {
  const previousEntriesByPath = interaction3dEntries(previousProject),
    nextEntriesByPath = interaction3dEntries(nextProject)
  for (const [entryPath, nextEntry] of nextEntriesByPath)
    if (!isDeepEqual(stripPositionZIndex(nextEntry), stripPositionZIndex(previousEntriesByPath.get(entryPath))))
      return true
  const nextSharedComponentIdSet = new Set(
    (nextProject?.sharedComponents || [])
      .filter((sharedComponentCandidate: any) => interaction3dEntries(sharedComponentCandidate).size)
      .map((sharedComponentEntry: any) => sharedComponentEntry.id),
  )
  return (nextProject?.pages || []).some((nextPage: any) => {
    const previousSharedComponentIdSet = new Set(
      (previousProject?.pages || []).find((previousPage: any) => previousPage.id === nextPage.id)?.sharedComponentIds ||
        [],
    )
    return (nextPage.sharedComponentIds || []).some(
      (sharedComponentId: any) =>
        nextSharedComponentIdSet.has(sharedComponentId) && !previousSharedComponentIdSet.has(sharedComponentId),
    )
  })
}
export async function guardInteraction3dChanges(currentProject: any, incomingProject: any) {
  changesInteraction3d(currentProject, incomingProject) && (await requestInteraction3dAccess())
}
/**
 * 是否显示「背景动态」开关。排除 natural-wood（静态插画，开关无意义）；抽成函数避免装配函数超复杂度门禁。
 */
function supportsBackgroundMotion(sceneStyle: string): boolean {
  return isWarmSceneStyle(sceneStyle) && sceneStyle !== 'natural-wood'
}

/** `createElement` 的最小签名的别名，避免把整个装配函数的闭包类型摊到这。 */
type CreateElement = (tagName: string, className?: string, textContent?: string) => DomControl

/**
 * 「缩放与拖移」开关 + 说明。=== true 默认关闭防升级突变；isViewEditing 时禁用；抽成模块级避免装配函数超复杂度。
 */
function appendViewGesturesControl(
  behaviorSection: DomControl,
  createElement: CreateElement,
  properties: Record<string, unknown>,
  isViewEditing: boolean,
  commitChange: (patch: Record<string, unknown>) => void,
): void {
  const toggleLabel = createElement('label', 'i3d-setting-toggle i3d-view-toggle'),
    toggleInput = createElement('input')
  Object.assign(toggleInput, {
    name: 'i3d-view-gestures-enabled',
    type: 'checkbox',
    checked: properties.viewGesturesEnabled === true,
    disabled: isViewEditing,
  })
  toggleLabel.append(createElement('span', '', '缩放与拖移'), toggleInput)
  toggleInput.addEventListener('change', () => {
    if (isViewEditing) return
    commitChange({
      properties: {
        viewGesturesEnabled: toggleInput.checked,
      },
    })
  })
  behaviorSection.append(
    toggleLabel,
    createElement(
      'p',
      'inspector-section-note',
      '单层支持双指拖移。双指捏合或滚轮可推进透视镜头，正交视角可调整取景大小。',
    ),
  )
}

export function renderInteraction3dThumbnail(thumbnailButton: any) {
  thumbnailButton.classList.add('interaction3d-thumbnail')
  thumbnailButton.append(createInteraction3dCover())
}
const cardStateByButton = new WeakMap()
export async function updateInteraction3dCard(cardButton: any) {
  const cardState = {
    denied: cardStateByButton.get(cardButton)?.denied === true,
  }
  cardStateByButton.set(cardButton, cardState)
  cardButton.disabled = true
  cardButton.title = '3D 交互'
  const titleElement = (cardButton as DomControl).querySelector<DomControl>('.interaction3d-cover-title')
  titleElement!.hidden = false
  cardState.denied || updateInteraction3dCoverMessage(titleElement, ['正在验证 3D 交互授权…'])
  try {
    if ((await requestInteraction3dAccess(), cardStateByButton.get(cardButton) !== cardState)) return
    cardState.denied = false
    cardButton.disabled = false
    cardButton.title = '添加 3D 交互控件'
    titleElement!.hidden = true
  } catch (accessError: any) {
    if (cardStateByButton.get(cardButton) !== cardState) return
    cardState.denied ||= accessError?.status === 403
    titleElement!.hidden = false
    updateInteraction3dCoverMessage(
      titleElement,
      cardState.denied
        ? undefined
        : [accessError?.status === 401 ? '登录状态已失效，请重新登录' : '暂时无法验证授权，请稍后重试'],
    )
    cardButton.title = accessError?.status === 403 ? '3D 交互' : '3D 交互暂时无法连接，请稍后重试'
  }
}
const sceneStateByKey = new Map(),
  inspectorAbortByHost = new WeakMap()
async function requestInteraction3dScene() {
  return withRequestTimeout(20000, async (abortSignal) => {
    const response = await fetch('/api/v1/modules/interaction3d/scenes', {
        method: 'POST',
        credentials: 'same-origin',
        signal: abortSignal,
      }),
      responseBody = await response.json().catch(() => ({}))
    if (!response.ok)
      throw new Error(typeof responseBody.detail == 'string' ? responseBody.detail : '户型载入失败，请重试。')
    if (!/^[0-9a-f]{32}$/.test(responseBody.sceneId || '')) throw new Error('户型载入失败，请重试。')
    return {
      sceneId: responseBody.sceneId,
    }
  })
}

const navigationEditBindingByComponentId = new Map()

/** 「属性」页每个控件上次展开的分组。模块级存储，因检查器重渲染会 replaceChildren()，节点状态活不过一次保存。 */
const lastOpenInspectorGroupByComponent = new Map<string, string>()

/** 属性页顶部搜索框的查询串与焦点状态。模块级存储，同上，搜索框容器会被重建，重建后回灌 value 与焦点。 */
let inspectorJumpQuery = ''
let inspectorJumpFocused = false
/** 上一次渲染的控件 id：换控件要清空搜索，否则「A 控件搜着扫地机」的查询串会带到 B 控件。 */
let lastInspectorJumpComponentId = ''

/** 属性页 7 个分组的中文名、图标与搜索关键词（图标均来自本地 MDI 7.4.47 目录）。 */
const INSPECTOR_GROUP_META: Readonly<Record<string, { icon: string; keywords: readonly string[] }>> = Object.freeze({
  // 「默认显示」已并入本组（打开时显示的楼层 / 分类），关键词一并收进来，
  // 否则搜「默认」会一个组都命中不了。
  layout: {
    icon: 'floor-plan',
    keywords: ['户型', '楼层', '布局', '显示', '房间', '默认', '默认显示', '默认楼层', '分类', '仪表'],
  },
  devices: {
    icon: 'devices',
    keywords: ['灯光', '环境', '设备', '扫地机', '安防', '摄像头', '门锁', '窗帘', '空调', '绑定'],
  },
  appearance: {
    icon: 'palette-outline',
    keywords: ['画面', '效果', '渲染', '分辨率', '清晰', '反射', '转动', '灯光效果'],
  },
  weather: { icon: 'weather-partly-cloudy', keywords: ['天气', '雨', '雪', '雾'] },
  view: { icon: 'video-input-antenna', keywords: ['视角', '导航', '相机', '聚焦', '跟随'] },
  popups: { icon: 'monitor-dashboard', keywords: ['弹窗', '大小', '位置', '透明度', '布局'] },
  interaction: { icon: 'cursor-default-gesture-outline', keywords: ['交互', '行为', '手势', '旋转', '闲置'] },
})
function bindNavigationEditEvents(componentId: any, editorView: any, handleEditEvent: any) {
  const existingBinding = navigationEditBindingByComponentId.get(componentId)
  if (existingBinding?.view === editorView) {
    existingBinding.handleEditEvent = handleEditEvent
    return
  }
  existingBinding?.unsubscribe?.()
  const navigationEditBinding = {
    view: editorView,
    handleEditEvent: handleEditEvent,
    unsubscribe: null as any,
  }
  navigationEditBindingByComponentId.set(componentId, navigationEditBinding)
  navigationEditBinding.unsubscribe = editorView?.subscribeEdit?.((editEvent: any) => {
    navigationEditBindingByComponentId.get(componentId)?.handleEditEvent?.(editEvent)
  })
}
const popupEditBindingByComponentId = new Map()
/** 弹窗检查器专属的编辑事件订阅：与导航位置订阅各自独立，互不覆盖。 */
function bindPopupEditEvents(componentId: any, editorView: any, handleEditEvent: any) {
  const existingBinding = popupEditBindingByComponentId.get(componentId)
  if (existingBinding?.view === editorView) {
    existingBinding.handleEditEvent = handleEditEvent
    return
  }
  existingBinding?.unsubscribe?.()
  const popupEditBinding = {
    view: editorView,
    handleEditEvent: handleEditEvent,
    unsubscribe: null as any,
  }
  popupEditBindingByComponentId.set(componentId, popupEditBinding)
  popupEditBinding.unsubscribe = editorView?.subscribeEdit?.((editEvent: any) => {
    popupEditBindingByComponentId.get(componentId)?.handleEditEvent?.(editEvent)
  })
}
export function renderInteraction3dInspector(hostElement: any, targetComponent: any, editorOptions: any) {
  inspectorAbortByHost.get(hostElement)?.abort()
  const inspectorAbortController = new AbortController()
  inspectorAbortByHost.set(hostElement, inspectorAbortController)
  const inspectorTimers = new Set<number>()
  const scheduleInspectorTimeout = (fn: () => void, delay: number) => {
    const timer = window.setTimeout(() => {
      inspectorTimers.delete(timer)
      if (!inspectorAbortController.signal.aborted) fn()
    }, delay)
    inspectorTimers.add(timer)
  }
  inspectorAbortController.signal.addEventListener(
    'abort',
    () => {
      for (const timer of inspectorTimers) window.clearTimeout(timer)
      inspectorTimers.clear()
    },
    { once: true },
  )
  cancelOtherInteraction3dViews(targetComponent?.type === 'interaction3d' ? targetComponent.id : null)
  let interaction3dInspectorElement = (hostElement as DomControl).querySelector<DomControl>('#interaction3d-inspector')
  interaction3dInspectorElement ||
    ((interaction3dInspectorElement = document.createElement('section') as DomControl),
    (interaction3dInspectorElement!.id = 'interaction3d-inspector'),
    (interaction3dInspectorElement!.className = 'inspector-form'),
    hostElement.append(interaction3dInspectorElement))
  const isSameComponentOpen =
      !interaction3dInspectorElement!.hidden &&
      interaction3dInspectorElement!.dataset.componentId === targetComponent?.id,
    previousScrollTop = hostElement.scrollTop,
    focusedControlName = interaction3dInspectorElement!.contains(document.activeElement)
      ? (document.activeElement as DomControl).name
      : '',
    previousMinHeight = interaction3dInspectorElement!.style.minHeight
  if (
    (isSameComponentOpen &&
      (interaction3dInspectorElement!.style.minHeight =
        interaction3dInspectorElement!.getBoundingClientRect().height + 'px'),
    (interaction3dInspectorElement!.hidden = targetComponent?.type !== 'interaction3d'),
    interaction3dInspectorElement!.hidden)
  ) {
    interaction3dInspectorElement!.style.minHeight = previousMinHeight
    return
  }
  interaction3dInspectorElement!.dataset.componentId = targetComponent.id
  // 换控件（含首次打开）：搜索串不跨控件沿用 —— 上一个控件搜的关键词与这个控件的分组无关。
  lastInspectorJumpComponentId !== targetComponent.id &&
    ((lastInspectorJumpComponentId = targetComponent.id), (inspectorJumpQuery = ''), (inspectorJumpFocused = false))
  /** 分组展开状态：同组件重渲染沿用 DOM 真实状态，否则回落到模块级记录的上次展开组。 */
  const openStateByGroup = new Map<string, boolean>()
  if (isSameComponentOpen)
    for (const detailsElement of interaction3dInspectorElement!.querySelectorAll<HTMLDetailsElement>(
      'details[data-inspector-group]',
    ))
      openStateByGroup.set(detailsElement.dataset.inspectorGroup!, detailsElement.open)
  else {
    const rememberedOpenGroupKey = lastOpenInspectorGroupByComponent.get(targetComponent.id)
    rememberedOpenGroupKey && openStateByGroup.set(rememberedOpenGroupKey, true)
  }
  interaction3dInspectorElement!.replaceChildren()
  /** 弹层布局存档：缩放比例 + 横向 / 纵向百分比位置。 */
  type PopupPresetConfig = {
    scale?: number
    x?: number
    y?: number
    /** 面板最大高度（占画面百分比，30–95），超出后内容在面板内部滚动。 */
    maxHeight?: number
    /** 显式标记「自定义大小与位置」；未设置时按 scale / maxHeight / x / y 推断。 */
    custom?: boolean
    [layoutKey: string]: any
  }

  let saveRejectedByInteraction3d = false
  const createElement = (tagName: any, className = '', textContent: any = '') =>
      domElement(document, tagName, className, textContent),
    createSection = (sectionTitle: any) => {
      const sectionElement = createElement('section', 'inspector-section')
      return (
        sectionElement.append(createElement('h3', '', sectionTitle)),
        interaction3dInspectorElement!.append(sectionElement),
        sectionElement
      )
    },
    createLabeledField = (containerElement: any, labelText: any, controlElement: any) => {
      const labelElement = createElement('label')
      return (
        labelElement.append(createElement('span', '', labelText), controlElement),
        containerElement.append(labelElement),
        controlElement
      )
    },
    commitChange = (propertiesPatch: any) =>
      Promise.resolve(editorOptions.onChange(propertiesPatch)).catch((changeError) => {
        // 保存被「3D 配置无效」拒掉时，下一步是「检查失效配置」——
        // 记下这次拒绝，检查通过后提示可以直接重试保存（而不是「没有发现失效配置」）。
        saveRejectedByInteraction3d = isInteraction3dSaveFailure(changeError)
        editorOptions.onError?.(changeError)
      }),
    properties = targetComponent.properties || {},
    position = targetComponent.position || {},
    programmaticControlSet = new WeakSet(),
    setControlValue = (inputControl: any, nextValue: any) => {
      inputControl.value = String(nextValue)
      programmaticControlSet.add(inputControl)
      try {
        inputControl.dispatchEvent?.(
          new Event('change', {
            bubbles: true,
          }),
        )
      } finally {
        programmaticControlSet.delete(inputControl)
      }
    },
    confirmChangeWithWarning = async (pendingProperties: any) =>
      (await confirmPerformanceWarning(performanceWarnings(properties, pendingProperties), {
        document: document,
        signal: inspectorAbortController.signal,
      })) &&
      !inspectorAbortController.signal.aborted &&
      !interaction3dInspectorElement!.hidden &&
      interaction3dInspectorElement!.dataset.componentId === targetComponent.id,
    interactionSettings = {
      rotationMode: properties.interaction?.rotationMode || 'free',
      panEnabled: false,
      zoomEnabled: false,
    },
    editorView = getInteraction3dEditorView(targetComponent.id),
    isViewEditing = !!editorView?.viewEditing,
    sourceCanvas = editorOptions.document?.canvas || {},
    canvasWidthPx = Number(sourceCanvas.width || 2778),
    canvasHeightPx = Number(sourceCanvas.height || 1940),
    componentWidthPx = Number(position.width || 100),
    componentHeightPx = Number(position.height || 100),
    layoutSection = createSection('基础'),
    layoutSectionLabelElement = createElement('div', 'inspector-grid two-columns'),
    layoutSectionTypeInput = createElement('input'),
    layoutSectionRemarkInput = createElement('input')
  Object.assign(layoutSectionTypeInput, { type: 'text', value: '3D 交互', readOnly: true })
  createLabeledField(layoutSectionLabelElement, '类型', layoutSectionTypeInput)
  Object.assign(layoutSectionRemarkInput, {
    id: 'interaction3d-label',
    name: 'i3d-label',
    type: 'text',
    maxLength: 128,
    value: properties.label || '',
    placeholder: '给这个 3D 控件起个容易辨认的名字',
  })
  // 备注是编辑期元数据：只用于在编辑器里分辨同款控件，不参与场景渲染。
  layoutSectionRemarkInput.addEventListener('change', () => {
    const nextLabel = String(layoutSectionRemarkInput.value || '').trim()
    if (nextLabel === String(properties.label || '')) return
    commitChange({ properties: { label: nextLabel } })
  })
  createLabeledField(layoutSectionLabelElement, '备注', layoutSectionRemarkInput)
  layoutSection.append(layoutSectionLabelElement)
  const layoutModeGroupElement = createElement('div', 'image-layout-options')
  layoutModeGroupElement.setAttribute('role', 'group')
  layoutModeGroupElement.setAttribute('aria-label', '3D 交互布局')
  const isFillLayout = properties.layoutMode === 'fill'
  for (const [layoutModeValue, layoutModeLabel] of [
    ['free', '自由'],
    ['fill', '铺满'],
  ]) {
    const layoutModeButton = createElement('button', '', layoutModeLabel)
    layoutModeButton.type = 'button'
    layoutModeButton.dataset.interaction3dLayout = layoutModeValue
    const isActiveLayoutMode = (isFillLayout ? 'fill' : 'free') === layoutModeValue
    layoutModeButton.classList.toggle('active', isActiveLayoutMode)
    layoutModeButton.setAttribute('aria-pressed', String(isActiveLayoutMode))
    layoutModeButton.addEventListener('click', () => {
      isActiveLayoutMode ||
        commitChange({
          properties: {
            layoutMode: layoutModeValue,
          },
        })
    })
    layoutModeGroupElement.append(layoutModeButton)
  }
  const layoutGridElement = createElement('div', 'inspector-grid two-columns')
  layoutSection.append(layoutModeGroupElement, layoutGridElement)
  layoutGridElement.hidden = isFillLayout
  const createPercentInput = (fieldLabel: any, fieldValue: any, minValue: any, maxValue: any, buildPatch: any) => {
    const fieldInputElement = createElement('input')
    Object.assign(fieldInputElement, {
      name: 'i3d-position-' + fieldLabel,
      type: 'number',
      min: String(minValue),
      max: String(maxValue),
      step: '.1',
      value: String(Math.round(fieldValue * 10) / 10),
      disabled: isFillLayout,
    })
    fieldInputElement.addEventListener('change', () => {
      Number.isFinite(fieldInputElement.valueAsNumber) &&
        commitChange(buildPatch(Math.max(minValue, Math.min(maxValue, fieldInputElement.valueAsNumber))))
    })
    createLabeledField(layoutGridElement, fieldLabel, fieldInputElement)
  }
  createPercentInput(
    '左侧（%）',
    ((Number(position.x || 0) + componentWidthPx / 2) / canvasWidthPx) * 100,
    0,
    100,
    (leftPercent: any) => ({
      position: {
        x: (leftPercent * canvasWidthPx) / 100 - componentWidthPx / 2,
      },
    }),
  )
  createPercentInput(
    '顶部（%）',
    ((Number(position.y || 0) + componentHeightPx / 2) / canvasHeightPx) * 100,
    0,
    100,
    (topPercent: any) => ({
      position: {
        y: (topPercent * canvasHeightPx) / 100 - componentHeightPx / 2,
      },
    }),
  )
  createPercentInput('宽度（%）', (componentWidthPx / canvasWidthPx) * 100, 0.1, 100, (widthPercent: any) => ({
    position: {
      width: (widthPercent * canvasWidthPx) / 100,
    },
  }))
  createPercentInput('高度（%）', (componentHeightPx / canvasHeightPx) * 100, 0.1, 100, (heightPercent: any) => ({
    position: {
      height: (heightPercent * canvasHeightPx) / 100,
    },
  }))
  createPercentInput('缩放（%）', Number(targetComponent.style?.scale || 1) * 100, 1, 500, (scalePercent: any) => ({
    style: {
      scale: scalePercent / 100,
    },
  }))
  createPercentInput('旋转（°）', Number(position.rotation || 0), -360, 360, (rotationDeg: any) => ({
    position: {
      rotation: rotationDeg,
    },
  }))
  const houseSection = createSection('户型'),
    houseStatusElement = createElement('p', 'inspector-section-note')
  houseStatusElement.setAttribute('role', 'status')
  const sceneStateKey = (editorOptions.document?.projectId || '') + '/' + targetComponent.id
  sceneStateByKey.has(sceneStateKey) ||
    sceneStateByKey.set(sceneStateKey, {
      state: 'idle',
      error: '',
    })
  const sceneState = sceneStateByKey.get(sceneStateKey),
    reloadSceneButton = createElement('button', '', '重新载入户型')
  reloadSceneButton.type = 'button'
  const lightingConfigButton = createElement('button', '', '配置灯光')
  lightingConfigButton.type = 'button'
  const environmentConfigButton = createElement('button', '', '配置环境')
  environmentConfigButton.type = 'button'
  const planRenderButton = createElement('button', '', '户型渲染')
  planRenderButton.type = 'button'
  const ensureEditorView = async (): Promise<Interaction3dEditorView | null> => {
    editorOptions.prepareCanvas?.()
    viewStatusElement.hidden = false
    viewStatusElement.textContent = '正在准备户型…'
    const readyView = await waitInteraction3dEditorView(targetComponent.id)
    return interaction3dInspectorElement!.hidden ||
      interaction3dInspectorElement!.dataset.componentId !== targetComponent.id
      ? null
      : ((viewStatusElement.hidden = true), readyView)
  }
  /** 配置入口统一前置：先拿到 3D 编辑器视图再选楼层，选中结果随 editingFloorId 传入；单层不弹窗；用户取消返回 null。 */
  let isConfigurationEntryPending = false
  /** 配置入口即时反馈：ensureConfigurationEntry 最长等 25 秒，挂一个状态行避免用户以为没反应。 */
  const configurationEntryStatusElement = createElement('p', 'i3d-config-entry-status')
  configurationEntryStatusElement.setAttribute('role', 'status')
  configurationEntryStatusElement.hidden = true
  const ensureConfigurationEntry = async (): Promise<{
    editorView: Interaction3dEditorView
    editingFloorId: string
  } | null> => {
    if (isConfigurationEntryPending) return null
    isConfigurationEntryPending = true
    interaction3dInspectorElement!.dataset.interaction3dEntryPending = 'true'
    configurationEntryStatusElement.textContent = '正在准备 3D 画面…'
    configurationEntryStatusElement.hidden = false
    try {
      await requestInteraction3dAccess()
      const readyView = await ensureEditorView()
      if (!readyView) return null
      const { chooseConfigurationFloor, currentConfigurationFloors } = await import(
        /* @vite-ignore */ runtimeModuleUrl('/api/v1/modules/interaction3d/editor/configuration-floor.js')
      )
      // 先刷新楼层：别的窗口可能刚存过户型（增删楼层），直接用编辑器视图里的
      // `metadata.floors` 会让用户选到一个已经不存在的楼层。
      const readyViewMetadata = readyView as {
          metadata?: { floors?: { id: string; name?: string }[]; syncKey?: string }
          syncKey?: string
        },
        metadataFloors = readyViewMetadata?.metadata?.floors || []
      let configurationFloors = metadataFloors
      if (typeof properties.sceneId === 'string' && properties.sceneId) {
        try {
          const currentFloors = await currentConfigurationFloors({
            sceneId: properties.sceneId,
            projectId: editorOptions.document?.projectId || '',
            since: readyViewMetadata?.syncKey || readyViewMetadata?.metadata?.syncKey || '',
            metadataFloors,
            signal: inspectorAbortController.signal,
          })
          configurationFloors = currentFloors.floors
          // 记下服务端游标。配置预览借用地形（不重建户型）前要拿它验一次「没变」（204）。
          ;(readyView as any).sourceSyncKey = currentFloors.syncKey || (readyView as any).sourceSyncKey || ''
        } catch (floorRefreshError) {
          if (inspectorAbortController.signal.aborted) return null
          // 刷新失败不直接挡住配置入口：有旧列表就退回去，并明确告诉用户可能不是最新的。
          if (!metadataFloors.length) {
            viewStatusElement.hidden = false
            viewStatusElement.textContent =
              floorRefreshError instanceof Error && floorRefreshError.message
                ? floorRefreshError.message
                : '读取最新楼层失败，请稍后重试。'
            return null
          }
          viewStatusElement.hidden = false
          viewStatusElement.textContent = '读取最新楼层失败，已使用当前户型楼层。'
        }
      }
      const editingFloorId = await chooseConfigurationFloor(configurationFloors, {
        document,
        signal: inspectorAbortController.signal,
      })
      // 选楼层期间检查器可能已被关掉/切到别的组件：此时直接放弃本次入口。
      if (
        inspectorAbortController.signal.aborted ||
        interaction3dInspectorElement!.hidden ||
        interaction3dInspectorElement!.dataset.componentId !== targetComponent.id
      )
        return null
      return editingFloorId === null ? null : { editorView: readyView, editingFloorId }
    } finally {
      isConfigurationEntryPending = false
      configurationEntryStatusElement.hidden = true
      delete interaction3dInspectorElement!.dataset.interaction3dEntryPending
    }
  }
  planRenderButton.addEventListener('click', async () => {
    if (lightingMode !== 'region') {
      planRenderButton.disabled = true
      try {
        if (!(await ensureEditorView())) return
        await requestInteraction3dAccess()
        const { openInteraction3dAppearanceEditor: openAppearanceEditor } = await import(
          /* @vite-ignore */ runtimeModuleUrl('/api/v1/modules/interaction3d/config-ui/config-editor.js')
        )
        await openAppearanceEditor({
          component: targetComponent,
          onSave: (savedBaseLighting: any) =>
            editorOptions.onChange({
              properties: {
                baseLighting: savedBaseLighting,
              },
            }),
        })
      } catch (appearanceError: any) {
        viewStatusElement.hidden = false
        viewStatusElement.textContent = appearanceError.message
      } finally {
        planRenderButton.disabled = false
      }
    }
  })
  const houseActionsElement = createElement('div', 'i3d-house-actions')
  houseSection.append(houseStatusElement, reloadSceneButton, houseActionsElement)
  const lightEffectsSection = createSection('灯光效果'),
    lightsSection = createSection('灯光')
  lightsSection.append(lightingConfigButton)
  const environmentSection = createSection('环境')
  environmentSection.append(environmentConfigButton)
  const devicesSection = createSection('设备'),
    configureDevicesButton = createElement('button', '', '配置设备')
  configureDevicesButton.type = 'button'
  devicesSection.append(configureDevicesButton)
  configureDevicesButton.addEventListener('click', async () => {
    configureDevicesButton.disabled = true
    try {
      const entry = await ensureConfigurationEntry()
      if (!entry) return
      const { openInteraction3dEditor: openDevicesEditor } = await import(
        /* @vite-ignore */ runtimeModuleUrl('/api/v1/modules/interaction3d/config-ui/config-editor.js')
      )
      await openDevicesEditor({
        component: targetComponent,
        deviceKind: 'devices',
        ...entry,
        document: editorOptions.document,
        entities: editorOptions.entities,
        states: editorOptions.states,
        pickers: editorOptions.pickers,
        getEntityTranslations: editorOptions.getEntityTranslations,
        onSave: (savedDeviceProperties: any) =>
          editorOptions.onChange(
            {
              properties: savedDeviceProperties,
            },
            {
              replaceProperties: true,
            },
          ),
      })
    } catch (devicesError: any) {
      editorOptions.onError?.(devicesError)
    } finally {
      configureDevicesButton.disabled = false
    }
  })
  const securitySection = createSection('安防'),
    configureSecurityButton = createElement('button', '', '配置安防')
  configureSecurityButton.type = 'button'
  securitySection.append(configureSecurityButton)
  configureSecurityButton.addEventListener('click', async () => {
    configureSecurityButton.disabled = true
    try {
      const entry = await ensureConfigurationEntry()
      if (!entry) return
      await requestInteraction3dAccess()
      const { openSecurityEditor: openSecurityEditor } = await import(
        /* @vite-ignore */ runtimeModuleUrl('/api/v1/modules/interaction3d/security/security-editor.js')
      )
      await openSecurityEditor({
        component: targetComponent,
        panelDocument: editorOptions.document,
        ...entry,
        entities: editorOptions.entities,
        pickers: editorOptions.pickers,
        getEntityTranslations: editorOptions.getEntityTranslations,
        onSave: async (savedSecurityConfig: any) => {
          await editorOptions.onChange({
            properties: {
              security: savedSecurityConfig.security,
            },
          })
        },
      })
    } catch (securityError: any) {
      editorOptions.onError?.(securityError)
    } finally {
      configureSecurityButton.disabled = false
    }
  })
  const vacuumSection = createSection('扫地机'),
    configureVacuumButton = createElement('button', '', '配置扫地机')
  configureVacuumButton.type = 'button'
  vacuumSection.append(configureVacuumButton)
  configureVacuumButton.addEventListener('click', async () => {
    configureVacuumButton.disabled = true
    try {
      const entry = await ensureConfigurationEntry()
      if (!entry) return
      const { openInteraction3dEditor: openVacuumEditor } = await import(
        /* @vite-ignore */ runtimeModuleUrl('/api/v1/modules/interaction3d/config-ui/config-editor.js')
      )
      await openVacuumEditor({
        component: targetComponent,
        deviceKind: 'vacuum',
        ...entry,
        document: editorOptions.document,
        entities: editorOptions.entities,
        states: editorOptions.states,
        pickers: editorOptions.pickers,
        getEntityTranslations: editorOptions.getEntityTranslations,
        onSave: (savedVacuumProperties: any) =>
          editorOptions.onChange(
            {
              properties: savedVacuumProperties,
            },
            {
              replaceProperties: true,
            },
          ),
      })
    } catch (vacuumError: any) {
      editorOptions.onError?.(vacuumError)
    } finally {
      configureVacuumButton.disabled = false
    }
  })
  sceneState.refresh = () => {
    houseStatusElement.isConnected &&
      ((houseStatusElement.textContent = properties.sceneId
        ? '已关联户型，可继续配置视角和灯光。'
        : sceneState.state === 'loading'
          ? '正在载入已保存的户型…'
          : sceneState.error || '尚未载入户型。'),
      (houseStatusElement.hidden = !!properties.sceneId),
      (reloadSceneButton.hidden = !!properties.sceneId || sceneState.state === 'loading'),
      (lightingConfigButton.disabled = !properties.sceneId || isViewEditing),
      (configureSecurityButton.disabled =
        configureVacuumButton.disabled =
        configureDevicesButton.disabled =
        environmentConfigButton.disabled =
          lightingConfigButton.disabled),
      (planRenderButton.disabled = !properties.sceneId || isViewEditing),
      // 舞台刚挂载时 iframe 里还没有画布，第一帧拿到的是「按配置推算」；
      // 舞台 ready 之后这里会再跑一次，换成实测值。
      refreshRenderRatioNote())
  }
  const loadScene = async () => {
    if (sceneState.state !== 'loading') {
      sceneState.state = 'loading'
      sceneState.error = ''
      sceneState.refresh()
      try {
        const loadedScene = await requestInteraction3dScene()
        await editorOptions.onChange({
          properties: loadedScene,
        })
        sceneState.state = 'ready'
      } catch (sceneLoadError: any) {
        sceneState.state = 'error'
        sceneState.error = sceneLoadError.name === 'TimeoutError' ? '户型载入超时，请重试。' : sceneLoadError.message
      }
      sceneState.refresh()
    }
  }
  reloadSceneButton.addEventListener('click', () => void loadScene())
  lightingConfigButton.addEventListener('click', async () => {
    lightingConfigButton.disabled = true
    try {
      const entry = await ensureConfigurationEntry()
      if (!entry) return
      await requestInteraction3dAccess()
      const { openInteraction3dEditor: openLightingEditor } = await import(
        /* @vite-ignore */ runtimeModuleUrl('/api/v1/modules/interaction3d/config-ui/config-editor.js')
      )
      await openLightingEditor({
        component: targetComponent,
        ...entry,
        document: editorOptions.document,
        entities: editorOptions.entities,
        states: editorOptions.states,
        pickers: editorOptions.pickers,
        getEntityTranslations: editorOptions.getEntityTranslations,
        onSave: (savedLightingProperties: any) =>
          editorOptions.onChange(
            {
              properties: savedLightingProperties,
            },
            {
              replaceProperties: true,
            },
          ),
      })
    } catch (lightingError: any) {
      editorOptions.onError?.(lightingError)
    } finally {
      lightingConfigButton.disabled = false
    }
  })
  environmentConfigButton.addEventListener('click', async () => {
    environmentConfigButton.disabled = true
    try {
      const entry = await ensureConfigurationEntry()
      if (!entry) return
      await requestInteraction3dAccess()
      const { openInteraction3dEditor: openEnvironmentEditor } = await import(
        /* @vite-ignore */ runtimeModuleUrl('/api/v1/modules/interaction3d/config-ui/config-editor.js')
      )
      await openEnvironmentEditor({
        component: targetComponent,
        deviceKind: 'environment',
        ...entry,
        document: editorOptions.document,
        entities: editorOptions.entities,
        states: editorOptions.states,
        pickers: editorOptions.pickers,
        getEntityTranslations: editorOptions.getEntityTranslations,
        onSave: (savedEnvironmentProperties: any) =>
          editorOptions.onChange(
            {
              properties: savedEnvironmentProperties,
            },
            {
              replaceProperties: true,
            },
          ),
      })
    } catch (environmentError: any) {
      editorOptions.onError?.(environmentError)
    } finally {
      environmentConfigButton.disabled = false
    }
  })
  // 「默认显示」段：多楼层仪表的打开楼层 / 切楼层策略 / 各层默认分类。
  // 运行时已在读 properties.navigationDefaults，这里补齐写入口。
  const defaultDisplaySection = createSection('默认显示'),
    defaultDisplayFieldsElement = createElement('div', 'i3d-default-fields'),
    defaultDisplayNoteElement = createElement('p', 'inspector-section-note', ''),
    navigationDefaultControls: any[] = []
  defaultDisplaySection.append(defaultDisplayFieldsElement, defaultDisplayNoteElement)
  defaultDisplayFieldsElement.hidden = true
  const navigationDefaultsOf = () => properties.navigationDefaults || {},
    currentFloorSwitchMode = () => (navigationDefaultsOf().floorSwitch === 'remember' ? 'remember' : 'same'),
    currentDefaultFloor = (floors: any[]) => defaultOpeningFloor(floors, properties),
    commitNavigationDefaults = async (floors: any[], defaultsPatch: any) => {
      if (isViewEditing) return
      const existingDefaults = navigationDefaultsOf(),
        nextDefaults = {
          floor: currentDefaultFloor(floors),
          floorSwitch: currentFloorSwitchMode(),
          ...(Object.hasOwn(existingDefaults, 'resetCategoryFromAll')
            ? { resetCategoryFromAll: existingDefaults.resetCategoryFromAll }
            : {}),
          categories: Object.fromEntries(
            floors
              .filter((floorEntry: any) => Object.hasOwn(existingDefaults.categories || {}, floorEntry.id))
              .map((floorEntry: any) => [floorEntry.id, existingDefaults.categories[floorEntry.id]]),
          ),
          ...defaultsPatch,
        }
      for (const controlElement of navigationDefaultControls) controlElement.disabled = true
      try {
        await commitChange({ properties: { navigationDefaults: nextDefaults } })
        properties.navigationDefaults = nextDefaults
      } catch (defaultsError: any) {
        editorOptions.onError?.(defaultsError)
        if (!inspectorAbortController.signal.aborted) renderNavigationDefaults(floors)
      } finally {
        for (const controlElement of navigationDefaultControls) controlElement.disabled = isViewEditing
      }
    },
    renderNavigationDefaults = (floors: any[]) => {
      if (inspectorAbortController.signal.aborted || !defaultDisplaySection.isConnected) return
      defaultDisplayFieldsElement.replaceChildren()
      navigationDefaultControls.length = 0
      if (!floors.length) {
        defaultDisplayFieldsElement.hidden = true
        defaultDisplayNoteElement.textContent = '载入户型后即可设置。'
        return
      }
      defaultDisplayFieldsElement.hidden = false
      const currentDefaults = navigationDefaultsOf(),
        switchMode = currentFloorSwitchMode(),
        appendSelect = (
          labelText: any,
          controlName: any,
          optionEntries: ReadonlyArray<readonly [any, any]>,
          selectedValue: any,
          onValueChange: any,
        ) => {
          const selectElement = createElement('select')
          ;(selectElement as HTMLSelectElement).name = controlName
          ;(selectElement as HTMLSelectElement).disabled = isViewEditing
          for (const [optionValue, optionLabel] of optionEntries) {
            const optionElement = createElement('option', '', optionLabel) as HTMLOptionElement
            optionElement.value = String(optionValue)
            selectElement.append(optionElement)
          }
          ;(selectElement as HTMLSelectElement).value = String(selectedValue)
          createLabeledField(defaultDisplayFieldsElement, labelText, selectElement)
          navigationDefaultControls.push(selectElement)
          selectElement.addEventListener('change', () => {
            ;(selectElement as HTMLSelectElement).disabled || onValueChange((selectElement as HTMLSelectElement).value)
          })
          return selectElement
        }
      if (floors.length > 1) {
        appendSelect(
          '打开时显示',
          'i3d-default-floor',
          [
            ['all', '全部楼层（ALL）'],
            ...floors.map((floorEntry: any) => [floorEntry.id, floorEntry.name || '未命名楼层']),
          ] as ReadonlyArray<any>,
          currentDefaultFloor(floors),
          (nextFloor: any) => void commitNavigationDefaults(floors, { floor: nextFloor }),
        )
        defaultDisplayFieldsElement.append(
          createElement('p', 'inspector-section-note', '打开或刷新时先显示这里。ALL 只显示全楼总览。'),
        )
        appendSelect(
          '切换楼层时',
          'i3d-floor-switch',
          [
            ['remember', '跟随自定义'],
            ['same', '同类型切换'],
          ] as ReadonlyArray<any>,
          switchMode,
          (nextFloorSwitch: any) => void commitNavigationDefaults(floors, { floorSwitch: nextFloorSwitch }),
        )
        defaultDisplayFieldsElement.append(
          createElement(
            'p',
            'inspector-section-note',
            switchMode === 'same' ? '单层之间切换时，继续显示当前分类。' : '切到哪一层，就显示下方为它设置的分类。',
          ),
        )
        if (switchMode === 'same') {
          const resetFromAllInput = createElement('input') as HTMLInputElement
          Object.assign(resetFromAllInput, {
            type: 'checkbox',
            name: 'i3d-reset-category-from-all',
            checked: currentDefaults.resetCategoryFromAll === true,
            disabled: isViewEditing,
          })
          resetFromAllInput.setAttribute('aria-label', '从 ALL 进入时恢复默认分类')
          navigationDefaultControls.push(resetFromAllInput)
          createLabeledField(defaultDisplayFieldsElement, '从 ALL 进入时恢复默认分类', resetFromAllInput)
            .parentElement!.className = 'i3d-setting-toggle i3d-view-toggle'
          resetFromAllInput.addEventListener('change', () => {
            resetFromAllInput.disabled ||
              void commitNavigationDefaults(floors, {
                resetCategoryFromAll: resetFromAllInput.checked,
              })
          })
          defaultDisplayFieldsElement.append(
            createElement(
              'p',
              'inspector-section-note',
              resetFromAllInput.checked
                ? '从 ALL 进入单层时，使用该层默认分类。'
                : '经过 ALL 后，继续保留此前选择的分类。',
            ),
          )
        }
        defaultDisplayFieldsElement.append(createElement('p', 'inspector-section-note', '各层默认分类'))
        defaultDisplayFieldsElement.append(
          createElement(
            'p',
            'inspector-section-note',
            // 三句与上游逐字一致：remember / same+resetFromAll / same。
            switchMode === 'remember'
              ? '每次切换到该楼层时使用。'
              : currentDefaults.resetCategoryFromAll === true
                ? '首次进入单层，或从 ALL 进入时使用。'
                : '首次进入单层时使用，之后保持当前分类。',
          ),
        )
      }
      for (const floorEntry of floors) {
        const availableCategoryChoices = FLOOR_CATEGORY_CHOICES.filter(([categoryKind]) =>
            configuredModuleKinds(properties, floorEntry.id).includes(categoryKind),
          ),
          currentCategory = defaultFloorCategory(properties, floorEntry.id)
        appendSelect(
          floors.length === 1 ? '打开时显示的分类' : floorEntry.name || '未命名楼层',
          'i3d-default-category-' + floorEntry.id,
          availableCategoryChoices,
          currentCategory,
          (nextCategory: any) =>
            void commitNavigationDefaults(floors, {
              categories: Object.fromEntries(
                floors.map((categoryFloorEntry: any) => [
                  categoryFloorEntry.id,
                  categoryFloorEntry.id === floorEntry.id
                    ? nextCategory
                    : defaultFloorCategory(properties, categoryFloorEntry.id),
                ]),
              ),
            }),
        )
      }
      defaultDisplayNoteElement.textContent =
        floors.length === 1
          ? '刷新或重新打开后，恢复这里设置的分类。'
          : switchMode === 'same'
            ? '本层没有同类设备时，会提示暂无设备；刷新或重开后恢复默认。'
            : '刷新或重新打开后，恢复默认楼层和分类。'
    }
  const viewSection = createSection('楼层视角'),
    viewFloorRowElement = createElement('div', 'i3d-view-floor-row')
  viewSection.append(viewFloorRowElement)
  const floorSelectElement = createElement('select')
  floorSelectElement.name = 'i3d-view-floor'
  floorSelectElement.disabled = isViewEditing
  createLabeledField(viewFloorRowElement, '视角楼层', floorSelectElement)
  const floorGapInput = createElement('input')
  Object.assign(floorGapInput, {
    name: 'i3d-floor-gap',
    type: 'number',
    min: '0',
    max: '20',
    step: '0.1',
    value: String(properties.floorGap ?? editorView?.metadata?.floorGap ?? 3),
  })
  createLabeledField(viewFloorRowElement, '楼层间距（m）', floorGapInput)
  floorGapInput.disabled = properties.floorSelection !== 'all'
  floorGapInput.addEventListener('change', () => {
    if (!floorGapInput.disabled) {
      if (Number.isFinite(floorGapInput.valueAsNumber)) {
        const clampedFloorGap = Math.max(0, Math.min(20, floorGapInput.valueAsNumber))
        ;(floorGapInput.value = String(clampedFloorGap)),
          commitChange({
            properties: {
              floorGap: clampedFloorGap,
            },
          })
      } else floorGapInput.value = String(properties.floorGap ?? editorView?.metadata?.floorGap ?? 3)
    }
  })
  const uniformOverviewStackInput = createElement('input')
  Object.assign(uniformOverviewStackInput, {
    name: 'i3d-uniform-overview-stack',
    type: 'checkbox',
    checked: properties.uniformOverviewStack ?? editorView?.metadata?.uniformOverviewStack ?? false,
  })
  createLabeledField(viewSection, '多层等比例叠加', uniformOverviewStackInput)
  uniformOverviewStackInput.parentElement.className = 'i3d-setting-toggle i3d-view-toggle'
  viewSection.append(
    createElement(
      'p',
      'inspector-section-note',
      '仅总览生效：各层使用相同视角。调小楼层间距可让各层继续靠近，允许重叠。',
    ),
  )
  uniformOverviewStackInput.addEventListener('change', () => {
    uniformOverviewStackInput.disabled ||
      commitChange({
        properties: {
          uniformOverviewStack: uniformOverviewStackInput.checked,
        },
      })
  })
  const floorNumberGroupElement = createElement('div', 'i3d-floor-number-group')
  floorNumberGroupElement.append(createElement('span', 'i3d-floor-number-title', '楼层编号'))
  const floorNumberFieldsElement = createElement('div', 'i3d-floor-number-fields')
  floorNumberGroupElement.append(floorNumberFieldsElement)
  viewSection.append(floorNumberGroupElement)
  const renderFloorNumberFields = (floorList: any) => {
      floorNumberFieldsElement.replaceChildren()
      floorNumberGroupElement.hidden = !floorList.length
      for (const [floorIndex, floorEntry] of floorList.entries()) {
        const floorId = floorEntry.id,
          floorName = floorEntry.name || '未命名楼层',
          floorNumber = properties.floorNumbers?.[floorId] ?? floorEntry.number ?? floorIndex + 1,
          floorNumberInput = createElement('input')
        Object.assign(floorNumberInput, {
          type: 'number',
          min: '-99',
          max: '99',
          step: '1',
          value: String(floorNumber),
          name: 'i3d-floor-number-' + floorId,
          title: '负数为地下层，1 为一层',
          disabled: isViewEditing,
        })
        createLabeledField(floorNumberFieldsElement, floorName, floorNumberInput)
        let committedFloorNumber = floorNumber
        floorNumberInput.addEventListener('change', async () => {
          let nextFloorNumber = floorNumberInput.valueAsNumber
          if (
            (nextFloorNumber === 0 && (nextFloorNumber = committedFloorNumber < 0 ? 1 : -1),
            !Number.isInteger(nextFloorNumber) || nextFloorNumber < -99 || nextFloorNumber > 99)
          ) {
            floorNumberInput.value = String(committedFloorNumber)
            return
          }
          const floorNumbersPatch = {
            ...properties.floorNumbers,
            [floorId]: nextFloorNumber,
          }
          floorNumberInput.disabled = true
          try {
            await editorOptions.onChange({
              properties: {
                floorNumbers: floorNumbersPatch,
              },
            })
            properties.floorNumbers = floorNumbersPatch
            committedFloorNumber = nextFloorNumber
            floorNumberInput.value = String(nextFloorNumber)
          } catch (floorNumberError: any) {
            floorNumberInput.value = String(committedFloorNumber)
            editorOptions.onError?.(floorNumberError)
          } finally {
            floorNumberInput.disabled = isViewEditing
          }
        })
      }
    },
    syncFloorControls = (editorViewState: any) => {
      if (!floorSelectElement.isConnected) return
      const floors = editorViewState?.metadata?.floors || []
      renderNavigationDefaults(floors)
      renderFloorNumberFields(floors)
      properties.floorGap === undefined &&
        Number.isFinite(editorViewState?.metadata?.floorGap) &&
        (floorGapInput.value = String(editorViewState.metadata.floorGap))
      floorSelectElement.replaceChildren()
      const floorOptions = floors.length
        ? [
            ...(floors.length > 1 ? [['all', '全部楼层']] : []),
            ...floors.map((floorOptionEntry: any) => [floorOptionEntry.id, floorOptionEntry.name || '未命名楼层']),
          ]
        : [[properties.floorSelection || 'all', '当前楼层']]
      for (const [floorOptionValue, floorOptionLabel] of floorOptions) {
        const floorOptionElement = createElement('option', '', floorOptionLabel)
        floorOptionElement.value = floorOptionValue
        floorSelectElement.append(floorOptionElement)
      }
      floorSelectElement.value = properties.floorSelection || floorOptions[0][0]
      floorGapInput.disabled = floorSelectElement.value !== 'all' || floors.length < 2
      uniformOverviewStackInput.disabled = floorGapInput.disabled
      properties.uniformOverviewStack === undefined &&
        (uniformOverviewStackInput.checked = editorViewState?.metadata?.uniformOverviewStack === true)
      floorSelectElement.disabled = isViewEditing || floors.length < 2
    }
  syncFloorControls(editorView)
  properties.sceneId &&
    !editorView?.metadata?.floors?.length &&
    typeof waitInteraction3dEditorView == 'function' &&
    waitInteraction3dEditorView(targetComponent.id)
      .then(syncFloorControls)
      .catch(() => {})
  floorSelectElement.addEventListener('change', async () => {
    if (isViewEditing) return
    const selectedFloorId = floorSelectElement.value,
      floorCameras = {
        ...properties.floorCameras,
      }
    properties.camera &&
      properties.floorSelection &&
      !floorCameras[properties.floorSelection] &&
      (floorCameras[properties.floorSelection] = properties.camera)
    const floorSelectionPatch = {
      floorSelection: selectedFloorId,
      floorCameras: floorCameras,
      camera: floorCameras[selectedFloorId] || null,
    }
    await commitChange({
      properties: floorSelectionPatch,
    }),
      renderInteraction3dInspector(
        hostElement,
        {
          ...targetComponent,
          properties: {
            ...properties,
            ...floorSelectionPatch,
          },
        },
        editorOptions,
      )
  })
  const viewEditingToggleButton = createElement(
    'button',
    isViewEditing ? 'primary' : '',
    isViewEditing ? '完成并固定' : '调整户型视角',
  )
  viewEditingToggleButton.type = 'button'
  viewEditingToggleButton.disabled = !properties.sceneId
  viewEditingToggleButton.setAttribute('aria-pressed', String(isViewEditing))
  const cancelViewEditingButton = createElement('button', '', '取消本次调整')
  cancelViewEditingButton.type = 'button'
  cancelViewEditingButton.hidden = !isViewEditing
  const viewStatusElement = createElement('p', 'inspector-section-note')
  viewStatusElement.hidden = true
  viewEditingToggleButton.addEventListener('click', async () => {
    viewEditingToggleButton.disabled = true
    try {
      const activeView = await ensureEditorView()
      if (!activeView) return
      if (activeView.viewEditing) {
        const capturedViewCamera = await activeView.captureView(),
          updatedFloorCameras = {
            ...properties.floorCameras,
            [properties.floorSelection || floorSelectElement.value]: capturedViewCamera,
          }
        await editorOptions.onChange({
          properties: {
            camera: capturedViewCamera,
            floorCameras: updatedFloorCameras,
            interaction: interactionSettings,
          },
        }),
          activeView.setViewEditing!(false),
          renderInteraction3dInspector(
            hostElement,
            {
              ...targetComponent,
              properties: {
                ...properties,
                camera: capturedViewCamera,
                floorCameras: updatedFloorCameras,
                interaction: interactionSettings,
              },
            },
            editorOptions,
          )
      } else activeView.setViewEditing!(true), renderInteraction3dInspector(hostElement, targetComponent, editorOptions)
    } catch (viewEditingError: any) {
      ;(viewStatusElement.hidden = false), (viewStatusElement.textContent = viewEditingError.message)
    } finally {
      viewEditingToggleButton.disabled = false
    }
  })
  cancelViewEditingButton.addEventListener('click', () => {
    getInteraction3dEditorView!(targetComponent.id)?.setViewEditing?.(false),
      renderInteraction3dInspector(hostElement, targetComponent, editorOptions)
  })
  houseActionsElement.append(viewEditingToggleButton)
  viewSection.append(houseActionsElement)
  viewSection.append(cancelViewEditingButton, viewStatusElement)
  const viewOptionsElement = createElement('div', 'i3d-view-options')
  viewOptionsElement.hidden = !isViewEditing
  viewSection.append(viewOptionsElement)
  const viewCamera = editorView?.viewCamera || properties.camera || {},
    executeViewCommand = async (commandName: any, commandValue: any) => {
      try {
        const currentEditorView = getInteraction3dEditorView(targetComponent.id)
        if (!currentEditorView?.viewEditing) return
        await currentEditorView.viewCommand(commandName, commandValue)
        renderInteraction3dInspector(hostElement, targetComponent, editorOptions)
      } catch (viewCommandError: any) {
        viewStatusElement.hidden = false
        viewStatusElement.textContent = viewCommandError.message
      }
    }
  ;((groupLabel, commandKey, groupOptions, activeOptionValue) => {
    const projectionControlElement = createElement('div', 'navigation-property-control'),
      projectionOptionsElement = createElement('div', 'navigation-segmented-options')
    projectionOptionsElement.setAttribute('role', 'group')
    projectionOptionsElement.setAttribute('aria-label', '3D ' + groupLabel)
    for (const [optionValue, optionLabel] of groupOptions) {
      const optionButton = createElement('button', '', optionLabel)
      optionButton.type = 'button'
      optionButton.disabled = !isViewEditing
      optionButton.classList.toggle('active', optionValue === activeOptionValue)
      optionButton.setAttribute('aria-pressed', String(optionValue === activeOptionValue))
      optionButton.addEventListener('click', () => void executeViewCommand(commandKey, optionValue))
      projectionOptionsElement.append(optionButton)
    }
    projectionControlElement.append(createElement('span', '', groupLabel), projectionOptionsElement)
    viewOptionsElement.append(projectionControlElement)
  })(
    '投影',
    'projection',
    [
      ['orthographic', '正交'],
      ['perspective', '透视'],
    ],
    viewCamera.mode || 'orthographic',
  )
  const focalLengthInput = createElement('input')
  Object.assign(focalLengthInput, {
    name: 'i3d-focal-length',
    type: 'number',
    min: '18',
    max: '120',
    step: '1',
    value: String(Math.round(viewCamera.focalLength || 50)),
    disabled: !isViewEditing || viewCamera.mode !== 'perspective',
  })
  focalLengthInput.addEventListener('change', () => {
    Number.isFinite(focalLengthInput.valueAsNumber) &&
      executeViewCommand('focal-length', Math.max(18, Math.min(120, focalLengthInput.valueAsNumber)))
  })
  createLabeledField(viewOptionsElement, '焦段（mm）', focalLengthInput)
  const navigationSection = createSection('导航位置')
  /** 舞台拖完抛回的位置：写回与下面输入框同一份 navigation 配置，并把输入框同步成新值。 */
  function applyDraggedNavigationPosition(editEvent: any) {
    if (!Number.isFinite(editEvent.x) || !Number.isFinite(editEvent.y)) return
    const draggedNavigationKey = editEvent.target === 'floors' ? 'floors' : 'categories'
    navigationSettings[draggedNavigationKey] = {
      ...navigationSettings[draggedNavigationKey],
      x: editEvent.x,
      y: editEvent.y,
    }
    for (const [positionAxisControl, positionGroupKey, positionAxisKey] of positionInputRefs)
      positionAxisControl.value = String(navigationSettings[positionGroupKey][positionAxisKey])
    commitChange({
      properties: {
        navigation: structuredClone(navigationSettings),
      },
    })
  }
  /** 3D 视图的编辑事件里与本面板相关的那条：拖动结束后的位置回写。 */
  function handleNavigationEditEvent(editEvent: any) {
    if (editEvent?.action === 'navigation-position') applyDraggedNavigationPosition(editEvent)
  }

  if (editorView) bindNavigationEditEvents(targetComponent.id, editorView, handleNavigationEditEvent)
  const isNavigationEditing = !!editorView?.navigationEditing,
    dragNavigationButton = createElement(
      'button',
      isNavigationEditing ? 'primary' : '',
      isNavigationEditing ? '完成调整' : '在画布上拖拽调整',
    )
  dragNavigationButton.type = 'button'
  dragNavigationButton.disabled = !properties.sceneId || isViewEditing
  dragNavigationButton.setAttribute('aria-pressed', String(isNavigationEditing))
  const dragNavigationNoteElement = createElement('p', 'inspector-section-note')
  dragNavigationNoteElement.hidden = !isNavigationEditing
  dragNavigationNoteElement.textContent =
    '在画布上拖动分类栏或楼层栏即可调整位置，松手后会写进下面的横向 / 纵向百分比；再点一次上方按钮结束调整。'

  const dragNavigationRowElement = createElement('div', 'i3d-navigation-drag-row')
  dragNavigationRowElement.append(dragNavigationButton)
  navigationSection.append(dragNavigationRowElement, dragNavigationNoteElement)
  dragNavigationButton.addEventListener('click', async () => {
    dragNavigationButton.disabled = true
    try {
      const activeView = await ensureEditorView()
      if (!activeView) return

      bindNavigationEditEvents(targetComponent.id, activeView, handleNavigationEditEvent)
      activeView.setNavigationEditing!(!activeView.navigationEditing)
      renderInteraction3dInspector(hostElement, targetComponent, editorOptions)
    } catch (navigationEditingError: any) {
      dragNavigationNoteElement.hidden = false
      dragNavigationNoteElement.textContent = navigationEditingError.message
    } finally {
      dragNavigationButton.disabled = false
    }
  })
  // 导航位置的键是**字面量联合**而不是 `string`：这样下面的读写不需要再 `as any`
  // （`navigationSettings` 是精确对象类型，用 `string` 索引在 `noImplicitAny` 下是错的）。
  type NavigationGroupKey = 'categories' | 'floors'
  type NavigationAxisKey = 'x' | 'y'
  const navigationSettings = {
      categories: {
        x: 50,
        y: 94,
        ...properties.navigation?.categories,
      },
      floors: {
        x: 96,
        y: 50,
        ...properties.navigation?.floors,
        fontSize: properties.navigation?.floors?.fontSize ?? 12,
      },
      followOffset: properties.navigation?.followOffset ?? 16,
    },
    positionInputRefs: Array<[any, NavigationGroupKey, NavigationAxisKey]> = []
  for (const [navigationGroupKey, navigationGroupLabel] of [
    ['categories', '分类栏'],
    ['floors', '楼层栏'],
  ] as const) {
    const navigationGroupElement = createElement('div', 'i3d-finishing-row')
    navigationSection.append(navigationGroupElement)
    for (const [axisKey, axisLabel] of [
      ['x', '横向'],
      ['y', '纵向'],
    ] as const) {
      const navigationAxisInput = createElement('input')
      Object.assign(navigationAxisInput, {
        name: 'i3d-navigation-' + navigationGroupKey + '-' + axisKey,
        type: 'number',
        min: '0',
        max: '100',
        step: '1',
        value: String(navigationSettings[navigationGroupKey][axisKey]),
        disabled: isViewEditing,
      })
      navigationAxisInput.addEventListener('change', () => {
        isViewEditing ||
          (Number.isFinite(navigationAxisInput.valueAsNumber) &&
            ((navigationSettings[navigationGroupKey][axisKey] = Math.max(
              0,
              Math.min(100, navigationAxisInput.valueAsNumber),
            )),
            commitChange({
              properties: {
                navigation: structuredClone(navigationSettings),
              },
            })),
          (navigationAxisInput.value = String(navigationSettings[navigationGroupKey][axisKey])))
      })
      createLabeledField(navigationGroupElement, '' + navigationGroupLabel + axisLabel + '（%）', navigationAxisInput)
      positionInputRefs.push([navigationAxisInput, navigationGroupKey, axisKey])
    }
  }
  const navigationScaleRowElement = createElement('div', 'i3d-finishing-row')
  navigationSection.append(navigationScaleRowElement)
  const scaleInputRefs: any = []
  for (const [scaleGroupKey, scaleGroupLabel] of [
    ['categories', '分类栏'],
    ['floors', '楼层栏'],
  ] as const) {
    const navigationScaleInput = createElement('input')
    Object.assign(navigationScaleInput, {
      name: 'i3d-navigation-' + scaleGroupKey + '-scale',
      type: 'number',
      min: '50',
      max: '1000',
      step: '5',
      value: String(Math.round((navigationSettings[scaleGroupKey].scale ?? 1) * 100)),
      disabled: isViewEditing,
    })
    navigationScaleInput.addEventListener('change', () => {
      isViewEditing ||
        (Number.isFinite(navigationScaleInput.valueAsNumber) &&
          ((navigationSettings[scaleGroupKey].scale =
            Math.max(50, Math.min(1000, navigationScaleInput.valueAsNumber)) / 100),
          commitChange({
            properties: {
              navigation: structuredClone(navigationSettings),
            },
          })),
        (navigationScaleInput.value = String(Math.round((navigationSettings[scaleGroupKey].scale ?? 1) * 100))))
    })
    createLabeledField(navigationScaleRowElement, scaleGroupLabel + '缩放（%）', navigationScaleInput)
    scaleInputRefs.push(navigationScaleInput)
  }
  const navigationFontRowElement = createElement('div', 'i3d-finishing-row')
  navigationSection.append(navigationFontRowElement)
  const navigationFontSizeInput = createElement('input')
  Object.assign(navigationFontSizeInput, {
    name: 'i3d-navigation-floors-font-size',
    type: 'number',
    min: '8',
    max: '48',
    step: '1',
    value: String(navigationSettings.floors.fontSize),
    disabled: isViewEditing,
  })
  navigationFontSizeInput.addEventListener('change', () => {
    if (isViewEditing) return
    if (Number.isFinite(navigationFontSizeInput.valueAsNumber)) {
      navigationSettings.floors.fontSize = Math.max(8, Math.min(48, navigationFontSizeInput.valueAsNumber))
      commitChange({
        properties: {
          navigation: structuredClone(navigationSettings),
        },
      })
    }
    navigationFontSizeInput.value = String(navigationSettings.floors.fontSize)
  })
  createLabeledField(navigationFontRowElement, '楼层栏字体大小（px）', navigationFontSizeInput)
  const resetNavigationButton = createElement('button', 'secondary-button', '恢复默认位置与大小')
  resetNavigationButton.type = 'button'
  resetNavigationButton.disabled = isViewEditing
  resetNavigationButton.addEventListener('click', () => {
    if (!isViewEditing) {
      Object.assign(navigationSettings, {
        categories: {
          x: 50,
          y: 94,
        },
        floors: {
          x: 96,
          y: 50,
          fontSize: 12,
        },
      })
      for (const [positionAxisControl, positionGroupKey, positionAxisKey] of positionInputRefs)
        positionAxisControl.value = String(navigationSettings[positionGroupKey][positionAxisKey])
      for (const scaleControl of scaleInputRefs) scaleControl.value = '100'
      navigationFontSizeInput.value = '12'
      commitChange({
        properties: {
          navigation: structuredClone(navigationSettings),
        },
      })
    }
  })
  navigationSection.append(resetNavigationButton)
  const behaviorSection = createSection('交互行为')
  let behaviorScope = properties.behaviorScope === 'page' ? 'page' : 'global'
  const behaviorPageOptions = [
    ['overview', 'ALL（全部楼层）'],
    ['light', '灯光'],
    ['environment', '环境'],
    ['devices', '设备'],
    ['vacuum', '扫地机'],
    ['security', '安防'],
  ]
  let behaviorPage = hostElement.dataset.behaviorPage || 'light',
    pageBehaviors = structuredClone(properties.pageBehaviors || {}),
    draftProperties = {
      ...properties,
      pageBehaviors: pageBehaviors,
    }
  const resolveCurrentBehavior = () =>
      resolvePageBehavior(
        {
          ...draftProperties,
          behaviorScope: behaviorScope,
          pageBehaviors: pageBehaviors,
        },
        behaviorPage,
      ),
    readBehaviorFlag = (behaviorKey: any) =>
      behaviorKey === 'hideIconsWhileRotating'
        ? (resolveCurrentBehavior() as any)[behaviorKey]
        : (resolveCurrentBehavior() as any)[behaviorKey].enabled,
    behaviorScopeRowElement = createElement('div', 'i3d-behavior-scope-row'),
    behaviorScopeSelect = createElement('select'),
    behaviorPageSelect = createElement('select')
  Object.assign(behaviorScopeSelect, {
    name: 'i3d-behavior-scope',
    disabled: isViewEditing,
  })
  behaviorScopeSelect.setAttribute('aria-label', '交互行为设置范围')
  for (const [scopeValue, scopeLabel] of [
    ['global', '全部页面'],
    ['page', '单页面'],
  ]) {
    const scopeOptionElement = createElement('option', '', scopeLabel)
    scopeOptionElement.value = scopeValue
    behaviorScopeSelect.append(scopeOptionElement)
  }
  behaviorScopeSelect.value = behaviorScope
  Object.assign(behaviorPageSelect, {
    name: 'i3d-behavior-page',
    disabled: isViewEditing,
  })
  behaviorPageSelect.setAttribute('aria-label', '交互设置页面')
  for (const [pageValue, pageLabel] of behaviorPageOptions) {
    const pageOptionElement = createElement('option', '', pageLabel)
    pageOptionElement.value = pageValue
    behaviorPageSelect.append(pageOptionElement)
  }
  behaviorPageSelect.value = behaviorPage
  const behaviorPageRowElement = createElement('div')
  behaviorPageRowElement.append(behaviorPageSelect)
  behaviorPageRowElement.hidden = behaviorScope !== 'page'
  behaviorScopeRowElement.append(behaviorScopeSelect, behaviorPageRowElement)
  behaviorSection.append(behaviorScopeRowElement)
  behaviorSection.append(
    createElement('p', 'inspector-section-note', '以下设置统一应用于所选范围；单页面未单独设置的参数沿用全部页面。'),
  )
  const commitBehavior = (behaviorField: any, behaviorValue: any) => {
      if (!isViewEditing) {
        if (behaviorScope === 'page') {
          const pageBehaviorValue = pageBehaviors[behaviorPage]?.[behaviorField],
            nextPageBehaviorValue =
              typeof behaviorValue == 'boolean'
                ? behaviorValue
                : {
                    ...(typeof pageBehaviorValue == 'boolean'
                      ? {
                          enabled: pageBehaviorValue,
                        }
                      : pageBehaviorValue || {}),
                    ...behaviorValue,
                  }
          pageBehaviors = {
            ...pageBehaviors,
            [behaviorPage]: {
              ...pageBehaviors[behaviorPage],
              [behaviorField]: nextPageBehaviorValue,
            },
          }
          commitChange({
            properties: {
              pageBehaviors: pageBehaviors,
            },
          })
        } else {
          const nextGlobalBehaviorValue =
            typeof behaviorValue == 'boolean'
              ? behaviorValue
              : {
                  ...(
                    resolvePageBehavior({
                      ...draftProperties,
                      behaviorScope: 'global',
                    }) as any
                  )[behaviorField],
                  ...behaviorValue,
                }
          draftProperties = {
            ...draftProperties,
            [behaviorField]: nextGlobalBehaviorValue,
          }
          commitChange({
            properties: {
              [behaviorField]: nextGlobalBehaviorValue,
            },
          })
        }
      }
    },
    commitBehaviorEnabled = (behaviorName: any, enabled: any) =>
      commitBehavior(
        behaviorName,
        behaviorName === 'hideIconsWhileRotating'
          ? enabled
          : {
              enabled: enabled,
            },
      )
  behaviorScopeSelect.addEventListener('change', () => {
    isViewEditing ||
      ((behaviorScope = behaviorScopeSelect.value),
      syncBehaviorControls(),
      commitChange({
        properties: {
          behaviorScope: behaviorScope,
          ...(behaviorScope === 'page'
            ? {
                pageBehaviors: pageBehaviors,
              }
            : {}),
        },
      }))
  })
  behaviorPageSelect.addEventListener('change', () => {
    ;(behaviorPage = behaviorPageSelect.value),
      (hostElement.dataset.behaviorPage = behaviorPage),
      syncBehaviorControls()
  })
  const rotationControlElement = createElement('div', 'navigation-property-control'),
    rotationOptionsElement = createElement('div', 'navigation-segmented-options three-columns')
  rotationOptionsElement.setAttribute('role', 'group')
  rotationOptionsElement.setAttribute('aria-label', '3D 旋转方式')
  for (const [rotationModeValue, rotationModeLabel] of [
    ['free', '自由'],
    ['horizontal', '仅左右'],
    ['vertical', '仅上下'],
  ]) {
    const rotationModeButton = createElement('button', '', rotationModeLabel)
    rotationModeButton.type = 'button'
    rotationModeButton.disabled = isViewEditing
    rotationModeButton.dataset.rotationMode = rotationModeValue
    const isActiveRotationMode = resolveCurrentBehavior().interaction.rotationMode === rotationModeValue
    rotationModeButton.classList.toggle('active', isActiveRotationMode)
    rotationModeButton.setAttribute('aria-pressed', String(isActiveRotationMode))
    rotationModeButton.addEventListener('click', () => {
      commitBehavior('interaction', {
        rotationMode: rotationModeValue,
      }),
        syncBehaviorControls()
    })
    rotationOptionsElement.append(rotationModeButton)
  }
  rotationControlElement.append(createElement('span', '', '旋转方式'), rotationOptionsElement)
  behaviorSection.append(rotationControlElement)
  appendViewGesturesControl(behaviorSection, createElement, properties, isViewEditing, commitChange)
  const autoRotateSection = createSection('自动旋转'),
    autoRotateSettings = {
      ...resolveCurrentBehavior().autoRotate,
    },
    autoRotateToggleLabel = createElement('label', 'i3d-setting-toggle i3d-view-toggle'),
    autoRotateEnabledInput = createElement('input')
  Object.assign(autoRotateEnabledInput, {
    name: 'i3d-auto-rotate-enabled',
    type: 'checkbox',
    checked: autoRotateSettings.enabled,
    disabled: isViewEditing,
  })
  autoRotateToggleLabel.append(createElement('span', '', '开启自动旋转'), autoRotateEnabledInput)
  const autoRotateFieldsElement = createElement('div', 'inspector-grid two-columns')
  autoRotateFieldsElement.hidden = !autoRotateSettings.enabled
  const autoRotateRowElement = createElement('div', 'i3d-auto-rotate-row'),
    autoRotateDirectionOptionsElement = createElement('div', 'navigation-segmented-options')
  autoRotateDirectionOptionsElement.setAttribute('role', 'group')
  autoRotateDirectionOptionsElement.setAttribute('aria-label', '自动旋转方向')
  for (const [directionValue, directionLabel] of [
    ['clockwise', '顺时针'],
    ['counterclockwise', '逆时针'],
  ]) {
    const directionButton = createElement('button', '', directionLabel)
    directionButton.type = 'button'
    directionButton.disabled = isViewEditing
    directionButton.dataset.direction = directionValue
    directionButton.classList.toggle('active', autoRotateSettings.direction === directionValue)
    directionButton.setAttribute('aria-pressed', String(autoRotateSettings.direction === directionValue))
    directionButton.addEventListener('click', () => {
      if (!(isViewEditing || autoRotateSettings.direction === directionValue)) {
        autoRotateSettings.direction = directionValue
        for (const siblingDirectionButton of autoRotateDirectionOptionsElement.children) {
          const isActiveDirection = siblingDirectionButton === directionButton
          siblingDirectionButton.classList.toggle('active', isActiveDirection),
            siblingDirectionButton.setAttribute('aria-pressed', String(isActiveDirection))
        }
        commitBehavior('autoRotate', {
          direction: autoRotateSettings.direction,
        })
      }
    })
    autoRotateDirectionOptionsElement.append(directionButton)
  }
  autoRotateRowElement.append(autoRotateToggleLabel, autoRotateDirectionOptionsElement)
  autoRotateSection.append(autoRotateRowElement, autoRotateFieldsElement)
  const createAutoRotateField = (
    autoRotateFieldLabel: any,
    settingKey: any,
    minBound: any,
    maxBound: any,
    stepSize: any,
  ) => {
    const autoRotateInput = createElement('input')
    Object.assign(autoRotateInput, {
      type: 'number',
      min: String(minBound),
      max: String(maxBound),
      step: String(stepSize),
      name: 'i3d-auto-rotate-' + settingKey,
      value: String(autoRotateSettings[settingKey]),
      disabled: isViewEditing || !autoRotateSettings.enabled,
    })
    autoRotateInput.addEventListener('change', () => {
      const typedSettingValue = autoRotateInput.valueAsNumber
      Number.isFinite(typedSettingValue) &&
        ((autoRotateSettings[settingKey] = Math.max(
          minBound,
          Math.min(maxBound, settingKey === 'idleSeconds' ? Math.round(typedSettingValue) : typedSettingValue),
        )),
        commitBehavior('autoRotate', {
          [settingKey]: autoRotateSettings[settingKey],
        })),
        (autoRotateInput.value = String(autoRotateSettings[settingKey]))
    })
    createLabeledField(autoRotateFieldsElement, autoRotateFieldLabel, autoRotateInput)
  }
  createAutoRotateField('等待时间（秒）', 'idleSeconds', 1, 3600, 1)
  createAutoRotateField('旋转速度（°/秒）', 'speed', 0.5, 30, 0.5)
  const returnToDefaultLabel = createElement('label', 'i3d-setting-toggle i3d-view-toggle i3d-return-default'),
    returnToDefaultInput = createElement('input')
  Object.assign(returnToDefaultInput, {
    name: 'i3d-auto-rotate-return-default',
    type: 'checkbox',
    checked: autoRotateSettings.returnToDefault,
    disabled: isViewEditing || !autoRotateSettings.enabled,
  })
  returnToDefaultLabel.append(createElement('span', '', '旋转前回到默认视角'), returnToDefaultInput)
  returnToDefaultInput.addEventListener('change', () => {
    returnToDefaultInput.disabled ||
      ((autoRotateSettings.returnToDefault = returnToDefaultInput.checked),
      commitBehavior('autoRotate', {
        returnToDefault: autoRotateSettings.returnToDefault,
      }))
  })
  autoRotateEnabledInput.addEventListener('change', () => {
    if (!isViewEditing) {
      ;(autoRotateSettings.enabled = autoRotateEnabledInput.checked),
        (autoRotateFieldsElement.hidden = !autoRotateSettings.enabled),
        (returnToDefaultInput.disabled = isViewEditing || !autoRotateSettings.enabled)
      for (const autoRotateChildInput of autoRotateFieldsElement.querySelectorAll('input'))
        autoRotateChildInput.disabled = isViewEditing || !autoRotateSettings.enabled
      commitBehaviorEnabled('autoRotate', autoRotateSettings.enabled)
    }
  })
  const idleExitSection = createSection('闲置退出聚焦'),
    idleExitSettings = {
      ...resolveCurrentBehavior().idleExitFocus,
    },
    idleExitToggleLabel = createElement('label', 'i3d-setting-toggle i3d-view-toggle'),
    idleExitEnabledInput = createElement('input')
  Object.assign(idleExitEnabledInput, {
    name: 'i3d-idle-exit-enabled',
    type: 'checkbox',
    checked: idleExitSettings.enabled,
    disabled: isViewEditing,
  })
  idleExitToggleLabel.append(createElement('span', '', '无操作时自动退出'), idleExitEnabledInput)
  const idleExitFieldsElement = createElement('div', 'inspector-grid')
  idleExitFieldsElement.hidden = !idleExitSettings.enabled
  const idleExitSecondsInput = createElement('input')
  Object.assign(idleExitSecondsInput, {
    name: 'i3d-idle-exit-seconds',
    type: 'number',
    min: '1',
    max: '3600',
    step: '1',
    value: String(idleExitSettings.idleSeconds),
    disabled: isViewEditing || !idleExitSettings.enabled,
  })
  idleExitSecondsInput.addEventListener('change', () => {
    idleExitSecondsInput.disabled ||
      (Number.isFinite(idleExitSecondsInput.valueAsNumber) &&
        ((idleExitSettings.idleSeconds = Math.max(1, Math.min(3600, Math.round(idleExitSecondsInput.valueAsNumber)))),
        commitBehavior('idleExitFocus', {
          idleSeconds: idleExitSettings.idleSeconds,
        })),
      (idleExitSecondsInput.value = String(idleExitSettings.idleSeconds)))
  })
  idleExitSecondsInput.setAttribute('aria-label', '闲置退出聚焦等待秒数')
  createLabeledField(idleExitFieldsElement, '等待时间（秒）', idleExitSecondsInput)
  idleExitEnabledInput.addEventListener('change', () => {
    idleExitEnabledInput.disabled ||
      ((idleExitSettings.enabled = idleExitEnabledInput.checked),
      (idleExitFieldsElement.hidden = !idleExitSettings.enabled),
      (idleExitSecondsInput.disabled = isViewEditing || !idleExitSettings.enabled),
      commitBehaviorEnabled('idleExitFocus', idleExitSettings.enabled))
  })
  idleExitSection.append(idleExitToggleLabel, idleExitFieldsElement)
  const iconVisibilitySection = createSection('图标显示')
  iconVisibilitySection.classList.add('i3d-icon-visibility-row')
  const idleHideIconsSettings = {
      ...resolveCurrentBehavior().idleHideIcons,
    },
    hideIconsToggleLabel = createElement('label', 'i3d-setting-toggle i3d-view-toggle'),
    hideIconsEnabledInput = createElement('input')
  Object.assign(hideIconsEnabledInput, {
    name: 'i3d-idle-icons-enabled',
    type: 'checkbox',
    checked: idleHideIconsSettings.enabled,
    disabled: isViewEditing,
  })
  hideIconsToggleLabel.append(createElement('span', '', '闲置后隐藏图标'), hideIconsEnabledInput)
  const hideIconsFieldsElement = createElement('div', 'inspector-grid')
  hideIconsFieldsElement.hidden = !idleHideIconsSettings.enabled
  const hideIconsSecondsInput = createElement('input')
  Object.assign(hideIconsSecondsInput, {
    name: 'i3d-idle-icons-seconds',
    type: 'number',
    min: '1',
    max: '3600',
    step: '1',
    value: String(idleHideIconsSettings.idleSeconds),
    disabled: isViewEditing || !idleHideIconsSettings.enabled,
  })
  hideIconsSecondsInput.addEventListener('change', () => {
    Number.isFinite(hideIconsSecondsInput.valueAsNumber) &&
      ((idleHideIconsSettings.idleSeconds = Math.max(
        1,
        Math.min(3600, Math.round(hideIconsSecondsInput.valueAsNumber)),
      )),
      commitBehavior('idleHideIcons', {
        idleSeconds: idleHideIconsSettings.idleSeconds,
      })),
      (hideIconsSecondsInput.value = String(idleHideIconsSettings.idleSeconds))
  })
  hideIconsSecondsInput.setAttribute('aria-label', '隐藏图标等待秒数')
  createLabeledField(hideIconsFieldsElement, '等待时间（秒）', hideIconsSecondsInput)
  hideIconsEnabledInput.addEventListener('change', () => {
    isViewEditing ||
      ((idleHideIconsSettings.enabled = hideIconsEnabledInput.checked),
      (hideIconsFieldsElement.hidden = !idleHideIconsSettings.enabled),
      (hideIconsSecondsInput.disabled = isViewEditing || !idleHideIconsSettings.enabled),
      commitBehaviorEnabled('idleHideIcons', idleHideIconsSettings.enabled))
  })
  iconVisibilitySection.append(hideIconsToggleLabel, hideIconsFieldsElement)
  const hideWhileRotatingLabel = createElement('label', 'i3d-setting-toggle i3d-view-toggle'),
    hideWhileRotatingInput = createElement('input')
  Object.assign(hideWhileRotatingInput, {
    type: 'checkbox',
    name: 'i3d-hide-icons-rotating',
    checked: readBehaviorFlag('hideIconsWhileRotating'),
    disabled: isViewEditing,
  })
  hideWhileRotatingInput.addEventListener('change', () =>
    commitBehaviorEnabled('hideIconsWhileRotating', hideWhileRotatingInput.checked),
  )
  hideWhileRotatingLabel.append(createElement('span', '', '旋转时隐藏图标'), hideWhileRotatingInput)
  iconVisibilitySection.append(hideWhileRotatingLabel)
  function syncBehaviorControls() {
    behaviorPageRowElement.hidden = behaviorScope !== 'page'
    const resolvedBehavior = resolveCurrentBehavior()
    Object.assign(autoRotateSettings, resolvedBehavior.autoRotate)
    Object.assign(idleExitSettings, resolvedBehavior.idleExitFocus)
    Object.assign(idleHideIconsSettings, resolvedBehavior.idleHideIcons)
    for (const rotationOptionButton of rotationOptionsElement.children) {
      const isActiveRotationOption =
        rotationOptionButton.dataset.rotationMode === resolvedBehavior.interaction.rotationMode
      rotationOptionButton.classList.toggle('active', isActiveRotationOption)
      rotationOptionButton.setAttribute('aria-pressed', String(isActiveRotationOption))
    }
    for (const directionOptionButton of autoRotateDirectionOptionsElement.children) {
      const isActiveDirectionOption = directionOptionButton.dataset.direction === autoRotateSettings.direction
      directionOptionButton.classList.toggle('active', isActiveDirectionOption)
      directionOptionButton.setAttribute('aria-pressed', String(isActiveDirectionOption))
    }
    for (const autoRotateFieldInput of autoRotateFieldsElement.querySelectorAll('input'))
      autoRotateFieldInput.value = String(autoRotateSettings[autoRotateFieldInput.name.replace('i3d-auto-rotate-', '')])
    returnToDefaultInput.checked = autoRotateSettings.returnToDefault
    idleExitEnabledInput.checked = idleExitSettings.enabled
    idleExitSecondsInput.value = String(idleExitSettings.idleSeconds)
    idleExitFieldsElement.hidden = !idleExitSettings.enabled
    idleExitSecondsInput.disabled = isViewEditing || !idleExitSettings.enabled
    hideIconsSecondsInput.value = String(idleHideIconsSettings.idleSeconds)
    autoRotateEnabledInput.checked = autoRotateSettings.enabled
    autoRotateFieldsElement.hidden = !autoRotateSettings.enabled
    returnToDefaultInput.disabled = isViewEditing || !autoRotateSettings.enabled
    for (const autoRotateChildFieldInput of autoRotateFieldsElement.querySelectorAll('input'))
      autoRotateChildFieldInput.disabled = isViewEditing || !autoRotateSettings.enabled
    idleHideIconsSettings.enabled = readBehaviorFlag('idleHideIcons')
    hideIconsEnabledInput.checked = idleHideIconsSettings.enabled
    hideIconsFieldsElement.hidden = !idleHideIconsSettings.enabled
    hideIconsSecondsInput.disabled = isViewEditing || !idleHideIconsSettings.enabled
    hideWhileRotatingInput.checked = readBehaviorFlag('hideIconsWhileRotating')
  }
  const displaySection = createSection('画面显示')
  displaySection.classList.add('i3d-picture-settings')
  let lightingMode = normalizeInteraction3dLightingMode(properties.lightingMode, properties.lightingModeVersion)
  const lightingModeSelect = createElement('select')
  lightingModeSelect.name = 'i3d-lighting-mode'
  lightingModeSelect.setAttribute('aria-label', '灯光模式')
  for (const [lightingModeValue, lightingModeLabel] of INTERACTION3D_LIGHTING_MODES) {
    const lightingModeOptionElement = createElement('option', '', lightingModeLabel)
    lightingModeOptionElement.value = lightingModeValue
    lightingModeSelect.append(lightingModeOptionElement)
  }
  lightingModeSelect.value = lightingMode
  createLabeledField(lightEffectsSection, '灯光模式', lightingModeSelect)
  lightingModeSelect.addEventListener('change', async () => {
    if (programmaticControlSet.has(lightingModeSelect)) return
    const nextLightingMode = normalizeInteraction3dLightingMode(lightingModeSelect.value, 2)
    if (nextLightingMode !== lightingMode) {
      setControlValue(lightingModeSelect, lightingMode), (lightingModeSelect.disabled = true)
      try {
        if (
          (await requestInteraction3dAccess(),
          !(await confirmChangeWithWarning({
            lightingMode: nextLightingMode,
          })))
        )
          return
        await editorOptions.onChange({
          properties: {
            lightingMode: nextLightingMode,
            lightingModeVersion: 2,
          },
        }),
          (lightingMode = nextLightingMode),
          setControlValue(lightingModeSelect, nextLightingMode),
          nextLightingMode === 'region' ? planRenderButton.remove() : lightEffectsSection.append(planRenderButton)
      } catch (lightingModeError: any) {
        setControlValue(lightingModeSelect, lightingMode), editorOptions.onError?.(lightingModeError)
      } finally {
        lightingModeSelect.disabled = isViewEditing
      }
    }
  })
  lightingMode !== 'region' && lightEffectsSection.append(planRenderButton)
  INTERACTION3D_LIGHTING_MODES.length < 2 && lightEffectsSection.remove()
  const backgroundVisibilityControlElement = createElement('div', 'navigation-property-control'),
    backgroundVisibilityOptionsElement = createElement('div', 'navigation-segmented-options')
  backgroundVisibilityOptionsElement.setAttribute('role', 'group')
  backgroundVisibilityOptionsElement.setAttribute('aria-label', '户型底图')
  for (const [visibilityValue, visibilityLabel] of [
    [true, '显示'],
    [false, '隐藏'],
  ]) {
    const visibilityButton = createElement('button', '', visibilityLabel)
    visibilityButton.type = 'button'
    const isActiveVisibility = (properties.backgroundVisible !== false) === visibilityValue
    visibilityButton.classList.toggle('active', isActiveVisibility)
    visibilityButton.setAttribute('aria-pressed', String(isActiveVisibility))
    visibilityButton.addEventListener('click', () => {
      isActiveVisibility ||
        commitChange({
          properties: {
            backgroundVisible: visibilityValue,
          },
        })
    })
    backgroundVisibilityOptionsElement.append(visibilityButton)
  }
  backgroundVisibilityControlElement.append(createElement('span', '', '户型底图'), backgroundVisibilityOptionsElement)
  displaySection.append(backgroundVisibilityControlElement)
  // 叶影与底图的联动不是一眼能看出来的，说明必须写在开关下面（上游同口径）。
  displaySection.append(
    createElement('p', 'inspector-section-note', '户型底图控制显示或隐藏；ALL 时叶影退向边缘，单层时叶影靠近。'),
  )
  const sceneStyleSelect = createElement('select')
  sceneStyleSelect.name = 'i3d-scene-style'
  sceneStyleSelect.setAttribute('aria-label', '材质风格')
  for (const [styleValue, styleLabel] of SCENE_STYLES) {
    const styleOptionElement = createElement('option', '', styleLabel)
    styleOptionElement.value = styleValue
    sceneStyleSelect.append(styleOptionElement)
  }
  const currentSceneStyle = normalizeSceneStyle(properties.sceneStyle)
  const isWarmWood = isWarmSceneStyle(currentSceneStyle)
  sceneStyleSelect.value = currentSceneStyle
  sceneStyleSelect.addEventListener('change', () => {
    if (programmaticControlSet.has(sceneStyleSelect)) return
    const sceneStyleValue = sceneStyleSelect.value
    commitChange({
      properties: {
        sceneStyle: sceneStyleValue,
      },
    })
  })
  createLabeledField(displaySection, '材质风格', sceneStyleSelect)

  // 材质主题：在「材质风格」之上再叠一层用户自定义覆盖。
  // 异步拉列表，拉不到就只留「跟随材质风格」——不能因为接口挂了让面板报错。
  const materialThemeSelect = createElement('select')
  materialThemeSelect.name = 'i3d-material-theme'
  materialThemeSelect.setAttribute('aria-label', '材质主题')
  const applyMaterialThemeOptions = (themes: Array<{ id: string; name: string; revision: number }>) => {
    const followOption = createElement('option', '', '跟随材质风格')
    followOption.value = ''
    materialThemeSelect.append(followOption)
    for (const theme of themes) {
      const themeOption = createElement('option', '', `${theme.name}（r${theme.revision}）`)
      themeOption.value = theme.id
      materialThemeSelect.append(themeOption)
    }
    materialThemeSelect.value =
      typeof properties.materialThemeId === 'string' && themes.some((theme) => theme.id === properties.materialThemeId)
        ? properties.materialThemeId
        : ''
  }
  applyMaterialThemeOptions([])
  void listMaterialThemes()
    .then((themes) => {
      if (programmaticControlSet.has(materialThemeSelect)) return
      applyMaterialThemeOptions(themes.map((theme) => ({ id: theme.id, name: theme.name, revision: theme.revision })))
    })
    .catch(() => {})
  materialThemeSelect.addEventListener('change', () => {
    if (programmaticControlSet.has(materialThemeSelect)) return
    commitChange({
      properties: {
        materialThemeId: materialThemeSelect.value || null,
      },
    })
  })
  createLabeledField(displaySection, '材质主题', materialThemeSelect)
  const backgroundThemeSelect = createElement('select')
  backgroundThemeSelect.name = 'i3d-background-theme'
  backgroundThemeSelect.setAttribute('aria-label', '背景主题')
  for (const [themeValue, themeLabel] of isWarmWood ? warmBackgroundChoices(currentSceneStyle) : BACKGROUND_THEMES) {
    const themeOptionElement = createElement('option', '', themeLabel)
    themeOptionElement.value = themeValue
    backgroundThemeSelect.append(themeOptionElement)
  }
  if (
    ((backgroundThemeSelect.value =
      isWarmWood && ['warm-sunlight', 'warm-dusk'].includes(properties.warmBackgroundTheme)
        ? properties.warmBackgroundTheme
        : isWarmWood
          ? 'warm-sunlight'
          : normalizeBackgroundTheme(properties.backgroundTheme)),
    (backgroundThemeSelect.disabled = false),
    backgroundThemeSelect.addEventListener('change', () => {
      programmaticControlSet.has(backgroundThemeSelect) ||
        commitChange({
          properties: isWarmWood
            ? {
                warmBackgroundTheme: backgroundThemeSelect.value,
              }
            : {
                backgroundTheme: normalizeBackgroundTheme(backgroundThemeSelect.value),
              },
        })
    }),
    createLabeledField(displaySection, '背景主题', backgroundThemeSelect),
    // 「背景动态」的显示条件见 `supportsBackgroundMotion`。
    supportsBackgroundMotion(currentSceneStyle))
  ) {
    const backgroundMotionToggle = createElement('input')
    backgroundMotionToggle.type = 'checkbox'
    backgroundMotionToggle.name = 'i3d-background-motion'
    backgroundMotionToggle.checked = properties.backgroundMotion !== false
    backgroundMotionToggle.setAttribute('aria-label', '背景动态')
    backgroundMotionToggle.addEventListener('change', () => {
      commitChange({
        properties: {
          backgroundMotion: backgroundMotionToggle.checked,
        },
      })
    })
    createLabeledField(displaySection, '背景动态', backgroundMotionToggle)
    backgroundMotionToggle.parentElement.className = 'i3d-setting-toggle i3d-view-toggle'
  }
  backgroundThemeSelect.title = isWarmWood
    ? '随材质风格切换，亮区跟随当前楼层底部；ALL 时跟随最底层。'
    : '微光围绕户型中心渐隐，随视角呈现远近层次。'
  // 天气效果：绑一个 `weather.*` 实体让 3D 场景跟着下雨/下雪，外加「先试看」的预览组。
  // 预览只影响 3D 画面、不动配置，12 秒后自动回到真实天气（见 runtime 的 previewWeather）。
  /**
   * 天气绑定按钮的文案：实体名 → 所属设备名 → 占位文案。
   * 绝不把实体 ID（如 `weather.wulumuqi`）印在按钮上；ID 只放在 `title` 里供排障。
   */
  const weatherEntityText = (boundEntityId: string, boundEntity?: any, boundState?: any) =>
    weatherEntityLabel(boundEntityId, boundEntity, boundState, editorOptions.entityDeviceName?.(boundEntityId)) ||
    (boundEntityId ? '已绑定天气实体' : '绑定天气实体')
  const weatherSection = createSection('天气效果'),
    weatherEntityId = resolveBoundWeatherEntityId(properties),
    weatherEntityRecord = (editorOptions.entities || []).find(
      (candidateWeatherEntity: any) =>
        (candidateWeatherEntity.entityId || candidateWeatherEntity.entity_id) === weatherEntityId,
    ),
    // 按钮显示**实体名**；实体 ID（如 `weather.wulumuqi`）对用户没有语义；
    // ID 退到 `title`，悬停仍可见。
    weatherEntityButton = createElement(
      'button',
      'secondary-button',
      weatherEntityText(
        weatherEntityId,
        weatherEntityRecord,
        weatherEntityState(editorOptions.states, weatherEntityId),
      ),
    )
  // 这一组不显示标题：分组靠下面「天气实体 / 天气预览」两行自述。
  ;(weatherSection.children[0] as HTMLElement).hidden = true
  weatherEntityButton.type = 'button'
  weatherEntityButton.name = 'i3d-weather-entity'
  weatherEntityButton.title = weatherEntityId || '绑定天气实体'
  weatherEntityButton.setAttribute('aria-label', '绑定天气实体')
  createLabeledField(weatherSection, '天气实体', weatherEntityButton)
  weatherEntityButton.addEventListener('click', async () => {
    try {
      await editorOptions.pickers?.entity?.({
        trigger: weatherEntityButton,
        current: weatherEntityId,
        deviceKind: 'weather',
        title: '绑定天气实体',
        onSelect: (selectedWeatherEntityId: any, selectedWeatherEntity?: any) => {
          getInteraction3dEditorView(targetComponent.id)?.closeWeatherPreview?.(),
            commitChange({
              properties: {
                weather: {
                  entityId: selectedWeatherEntityId,
                },
              },
            }),
            // 面板重建前先就地换文案，避免用户看到「选完了却还是旧字」。
            (weatherEntityButton.textContent = weatherEntityText(
              selectedWeatherEntityId,
              selectedWeatherEntity,
              weatherEntityState(editorOptions.states, selectedWeatherEntityId),
            )),
            (weatherEntityButton.title = selectedWeatherEntityId || '绑定天气实体')
        },
      })
    } catch (weatherPickerError: any) {
      editorOptions.onError?.(weatherPickerError)
    }
  })
  const weatherPreviewSeconds = Math.round(WEATHER_PREVIEW_TIMEOUT_MS / 1000),
    weatherPreviewNoteDefault = `仅跟随天气状态；预览 ${weatherPreviewSeconds} 秒后恢复实际天气。`,
    // 15 个可预览天气按三列排，5 行刚好不把检查器撑高。
    weatherPreviewGroupElement = createElement('div', 'navigation-segmented-options three-columns'),
    weatherPreviewNoteElement = createElement('p', 'inspector-section-note', weatherPreviewNoteDefault),
    weatherPreviewButtonByState = new Map<string, HTMLElement>()
  /** 按运行时回报的预览态更新高亮与说明文案；空串表示已回到真实天气。 */
  function renderWeatherPreviewState(activePreviewState: string) {
    for (const [previewState, previewButton] of weatherPreviewButtonByState) {
      const isActive = previewState === activePreviewState
      previewButton.classList.toggle('active', isActive)
      previewButton.setAttribute('aria-pressed', String(isActive))
    }
    const activePreviewLabel = WEATHER_PREVIEWS.find(([previewKey]) => previewKey === activePreviewState)?.[1] || ''
    weatherPreviewNoteElement.textContent = activePreviewLabel
      ? `正在预览${activePreviewLabel}，${weatherPreviewSeconds} 秒后恢复实际天气。`
      : weatherPreviewNoteDefault
  }
  let weatherPreviewSubscribed = false
  /**
   * 订阅一次即可；预览到期由运行时回调，面板重开也能立刻对齐当前预览态。
   *
   * 只有真的拿到取消订阅函数才算订阅成功：视图可能还没暴露该方法（旧 runtime），
   * 提前把标志置位会让本次面板会话永远不再重试。
   */
  function bindWeatherPreviewSubscription(weatherEditorView: Interaction3dEditorView | null | undefined) {
    if (!weatherEditorView || weatherPreviewSubscribed) return
    const unsubscribe = weatherEditorView.onWeatherPreviewChange?.(renderWeatherPreviewState)
    if (typeof unsubscribe !== 'function') return
    weatherPreviewSubscribed = true
    inspectorAbortController.signal.addEventListener('abort', () => unsubscribe(), { once: true })
  }
  weatherPreviewGroupElement.setAttribute('role', 'group')
  weatherPreviewGroupElement.setAttribute('aria-label', '天气预览')
  for (const [weatherPreviewState, weatherPreviewLabel] of WEATHER_PREVIEWS) {
    const weatherPreviewButton = createElement('button', '', weatherPreviewLabel)
    weatherPreviewButton.type = 'button'
    weatherPreviewButton.dataset.weatherPreview = weatherPreviewState
    weatherPreviewButton.setAttribute('aria-pressed', 'false')
    weatherPreviewButton.addEventListener('click', async () => {
      try {
        const weatherEditorView = await ensureEditorView()
        if (!weatherEditorView) throw new Error('3D 画布尚未就绪，请等户型加载完成后再试看天气。')
        bindWeatherPreviewSubscription(weatherEditorView)
        if (!weatherEditorView.previewWeather?.(weatherPreviewState))
          throw new Error('当前户型暂不可预览，请退出视角或范围调整后重试。')
      } catch (weatherPreviewError: any) {
        editorOptions.onError?.(weatherPreviewError)
      }
    })
    weatherPreviewButtonByState.set(weatherPreviewState, weatherPreviewButton)
    weatherPreviewGroupElement.append(weatherPreviewButton)
  }
  const stopWeatherPreviewButton = createElement('button', 'secondary-button', '结束预览')
  // 面板重开时视图通常已就绪：就地订阅，能把仍在进行的预览态立刻画到按钮上。
  bindWeatherPreviewSubscription(getInteraction3dEditorView(targetComponent.id))
  stopWeatherPreviewButton.type = 'button'
  stopWeatherPreviewButton.addEventListener('click', () => {
    getInteraction3dEditorView(targetComponent.id)?.closeWeatherPreview?.()
  })
  weatherSection.append(weatherPreviewGroupElement, stopWeatherPreviewButton, weatherPreviewNoteElement)
  const wallOpacityModeSelect = createElement('select')
  wallOpacityModeSelect.name = 'i3d-wall-opacity-mode'
  wallOpacityModeSelect.setAttribute('aria-label', '墙体透明度模式')
  for (const [opacityModeValue, opacityModeLabel] of [
    ['diy', '沿用户型 DIY'],
    ['custom', '统一调整'],
  ]) {
    const opacityModeOptionElement = createElement('option', '', opacityModeLabel)
    opacityModeOptionElement.value = opacityModeValue
    wallOpacityModeSelect.append(opacityModeOptionElement)
  }

  const hasCustomWallOpacity = typeof properties.wallOpacity == 'number' && Number.isFinite(properties.wallOpacity)
  wallOpacityModeSelect.value = hasCustomWallOpacity ? 'custom' : 'diy'
  wallOpacityModeSelect.addEventListener('change', () => {
    commitChange({
      properties: {
        wallOpacity: wallOpacityModeSelect.value === 'custom' ? (properties.wallOpacity ?? 0.32) : null,
      },
    })
  })
  createLabeledField(displaySection, '墙体透明度', wallOpacityModeSelect)
  const wallOpacityRowElement = createElement('div', 'i3d-wall-opacity-row'),
    wallOpacityRangeInput = createElement('input'),
    wallOpacityNumberInput = createElement('input')
  wallOpacityRowElement.hidden = !hasCustomWallOpacity
  for (const [opacityInput, opacityInputType] of [
    [wallOpacityRangeInput, 'range'],
    [wallOpacityNumberInput, 'number'],
  ]) {
    Object.assign(opacityInput, {
      type: opacityInputType,
      min: '0',
      max: '100',
      step: '1',
      value: String(Math.round((properties.wallOpacity ?? 0.32) * 100)),
      disabled: !hasCustomWallOpacity,
    })
    opacityInput.setAttribute('aria-label', opacityInputType === 'range' ? '墙体透明度' : '墙体透明度百分比')
    /* 自绘轨道的左侧填充靠 `--progress-pct` 裁切，初值必须自己写一次，否则条子整段留灰。 */
    opacityInputType === 'range' && syncHtmlRangeProgress(opacityInput as any)
    opacityInput.addEventListener('input', () => {
      ;(opacityInput === wallOpacityRangeInput ? wallOpacityNumberInput : wallOpacityRangeInput).value =
        opacityInput.value
      opacityInput === wallOpacityRangeInput && syncHtmlRangeProgress(wallOpacityRangeInput)
    })
    opacityInput.addEventListener('change', () => {
      const nextOpacityPercent = Number(opacityInput.value)
      Number.isFinite(nextOpacityPercent) &&
        commitChange({
          properties: {
            wallOpacity: Math.max(0, Math.min(100, nextOpacityPercent)) / 100,
          },
        })
    })
    wallOpacityRowElement.append(opacityInput)
  }
  const wallOpacityUnitElement = createElement('span', 'i3d-wall-opacity-unit', '%')
  wallOpacityRowElement.append(wallOpacityUnitElement)
  wallOpacityRowElement.title = '0% 全透明，100% 实心；切换风格保留此设置。'
  displaySection.append(
    wallOpacityRowElement,
    createElement('p', 'inspector-section-note', '仅影响当前控件，保留户型 DIY。'),
  )
  const renderScaleSelect = createElement('select')
  renderScaleSelect.name = 'i3d-render-scale'
  for (const [renderScaleValue, renderScaleLabel] of [
    [1.5, '高清 150%（桌面）'],
    [1, '标准 100%'],
    [0.8, '均衡 80%（墙板）'],
    [0.75, '均衡 75%'],
    [0.5, '流畅 50%'],
    [0.25, '低负载 25%'],
  ]) {
    const renderScaleOptionElement = createElement('option', '', renderScaleLabel)
    renderScaleOptionElement.value = String(renderScaleValue)
    renderScaleSelect.append(renderScaleOptionElement)
  }
  const renderScaleSection = createSection('渲染分辨率')
  renderScaleSection.classList.add('i3d-render-scale-section')
  renderScaleSelect.setAttribute('aria-label', '渲染分辨率')
  renderScaleSelect.value = String(properties.renderScale ?? 0.8)
  renderScaleSelect.addEventListener('change', async () => {
    if (programmaticControlSet.has(renderScaleSelect)) return
    const nextRenderScale = Number(renderScaleSelect.value),
      currentRenderScale = properties.renderScale ?? 0.8
    setControlValue(renderScaleSelect, currentRenderScale), (renderScaleSelect.disabled = true)
    try {
      ;(await confirmChangeWithWarning({
        renderScale: nextRenderScale,
      })) &&
        (await commitChange({
          properties: {
            renderScale: nextRenderScale,
          },
        }))
    } finally {
      renderScaleSelect.disabled = isViewEditing
    }
  })
  renderScaleSection.append(renderScaleSelect)
  renderScaleSelect.title =
    '标准 100% 在 2× 屏上即屏幕原生分辨率；高清 150% 适合 1× 屏或 1.5× 档位，在 2× 屏上受 2× 上限限制不会增加像素。墙板等低性能设备建议均衡 80%；画面卡顿时可降低渲染分辨率。'
  /**
   * 「当前实际像素比」——把 3D 画面真正拿到的渲染倍率写在选项下面。
   *
   * 为什么要写出来：3D 变糊只有三个来源（渲染分辨率、屏幕像素比上限 2×、GPU 兼容模式），
   * 三者都发生在舞台 iframe 内部，检查器上原本完全看不见，于是「突然有点糊」只能靠猜。
   * 这里直接读舞台画布的 `width / clientWidth`（同源可读）—— 是**实测值**而不是按公式推算，
   * 兼容模式那种「像素比被悄悄压到 1×」也能立刻显形。
   *
   * 兼容模式的原因优先问模块本身（localStorage 与舞台共享），实测比值只作兜底：
   * 只凭比值猜，会把「用户自己选了 100%」也误判成熔断。
   */
  const renderRatioNoteElement = createElement('p', 'inspector-section-note')
  renderRatioNoteElement.dataset.i3dRenderRatio = ''
  /**
   * 「清晰度」按钮的状态同步器。
   *
   * 说明文字和按钮必须**同源**：两者都由「实测像素比 + 兼容模式是否生效 + 当前渲染分辨率」
   * 推导，否则会出现「说明写着已到上限、下面却摆着一个可点的还原按钮」这种自相矛盾。
   * 用可空持有者而不是直接引用，是因为按钮要在这个函数之后才创建（`sceneState.refresh`
   * 早于按钮定义就会调到它，直接引用会踩 TDZ）。
   */
  let syncClarityActionUi: (() => void) | null = null
  /**
   * 找出舞台里「真正在显示画面的那张画布」。
   *
   * 舞台文档里同时存在多张 canvas：`plan-stage` 的 1×1 探测画布、`#preview-3d` 里的
   * 渲染器画布、以及灯光缓存的 2D 浮层。随便 `find(width > 1)` 会抓到**浮层**，
   * 它的尺寸更新时机比渲染器晚一拍 —— 面板于是读到旧值，表现为「说明写着 2.0×，
   * 实际画面还是 1×」这种自相矛盾。
   *
   * 判定顺序：先按 `#preview-3d` 收窄，再取**面积最大**的那张（渲染器永远铺满容器），
   * 最后要求它真的可见。找不到就返回 null，由调用方退回「按配置推算」。
   */
  const findStageRenderCanvas = (): HTMLCanvasElement | null => {
    try {
      const stageFrame = document.querySelector<HTMLIFrameElement>('.hb-component-interaction3d iframe.i3d-frame')
      const stageDocument = stageFrame?.contentDocument
      if (!stageDocument) return null
      const previewRoot = stageDocument.querySelector('#preview-3d') || stageDocument
      let bestCanvas: HTMLCanvasElement | null = null
      let bestArea = 0
      for (const canvasProbe of previewRoot.querySelectorAll('canvas')) {
        const canvasRect = canvasProbe.getBoundingClientRect()
        const area = canvasRect.width * canvasRect.height
        // 1×1 探针与未布局的隐藏画布面积都是 0，天然被排除。
        if (area > bestArea) {
          bestCanvas = canvasProbe
          bestArea = area
        }
      }
      return bestCanvas
    } catch {
      // 跨源 / 文档已卸载：调用方按「按配置推算」处理，不阻断面板渲染。
      return null
    }
  }
  /**
   * 读「舞台实测像素比」与「配置期望值」——说明文字、按钮判定、收敛轮询共用这一处。
   *
   * 为什么必须单点测量：这段逻辑原本在三个地方各抄了一遍画布查找，任何一处口径漂移都会
   * 让「说明说 1×、按钮说没事」这类自相矛盾重现。舞台未就绪（iframe 还没画布）时
   * `liveRatio` 退回 `plannedRatio`，即「按配置推算」，避免把加载中误报成被降级。
   */
  const inspectStagePixelRatio = () => {
    const stageCanvas = findStageRenderCanvas()
    // 读控件而不是闭包里的 `properties`：改完分辨率后控件已同步，旧快照会晚一拍。
    const screenRatio = window.devicePixelRatio || 1,
      configuredScale = Number(renderScaleSelect.value) || Number(properties.renderScale ?? 0.8),
      // 与舞台的 `idleRenderPixelRatio` 同口径：min(min(dpr, 2) × renderScale, 2)。
      plannedRatio = Math.min(Math.min(screenRatio, 2) * configuredScale, 2),
      stageWidthPx = stageCanvas?.getBoundingClientRect().width || 0,
      liveRatio = stageCanvas && stageWidthPx > 1 ? stageCanvas.width / stageWidthPx : plannedRatio
    return {
      stageCanvas,
      screenRatio,
      configuredScale,
      plannedRatio,
      liveRatio,
      /** 0.05 的容差：0.8/1.5 这类档位乘出来本来就不是整数，不该因此误报。 */
      isBelowConfigured: plannedRatio - liveRatio > 0.05,
      isSofterThanScreen: liveRatio + 0.05 < screenRatio,
    }
  }
  const refreshRenderRatioNote = () => {
    const { screenRatio, configuredScale, plannedRatio, liveRatio, isBelowConfigured, isSofterThanScreen } =
      inspectStagePixelRatio()
    const ratioText = liveRatio.toFixed(2).replace(/0$/, '') + '×'
    // 0.05 的容差：0.8/1.5 这类档位乘出来本来就不是整数，不该因此误报。
    //
    // 「被压低」= 配置要求 N× 但实测只拿到更少。**不能**用 `liveRatio < screenRatio` 判断：
    // 兼容模式在渲染分辨率 100% 时同样把 2× 压成 1×，那种情况下旧写法会误报成
    // 「分辨率不够、请调到 150%」——而兼容模式开着时调到 150% 依然是 1×，是条死建议。
    const compatReason = describeCompatState(),
      isCompatCapped = isBelowConfigured && compatReason !== null,
      // 兼容模式开着，但像素比其实已经是配置要求的满档（例如舞台还没重新应用）：
      // 此时没有可恢复的东西，只能说「等它生效」。仅当配置本身要求 >1× 时才谈得上被兼容模式影响：
      // 50%/25% 在 2× 屏上本来就只有 1×/0.5×，不能误报成「兼容模式已退出」。
      isCompatPendingApply = compatReason !== null && !isBelowConfigured && plannedRatio > 1.05,
      hasNoSuperSampling =
        !isSofterThanScreen && !isCompatCapped && screenRatio > 1.2 && liveRatio <= screenRatio + 0.05
    renderRatioNoteElement.dataset.i3dRenderRatioState = isSofterThanScreen || isCompatCapped ? 'soft' : 'ok'
    renderRatioNoteElement.textContent =
      '当前实际像素比 ' +
      ratioText +
      '（渲染分辨率 ' +
      Math.round(configuredScale * 100) +
      '% × 屏幕 ' +
      screenRatio.toFixed(1).replace(/\.0$/, '') +
      ' 倍，上限 2×）。' +
      (isCompatCapped
        ? '像素比被压到 ' +
          liveRatio.toFixed(1).replace(/\.0$/, '') +
          '×：3D 兼容模式生效了（' +
          (compatReason === 'url'
            ? '地址栏强制开启'
            : compatReason === 'restore-failed'
              ? '上次恢复满画质就把 GPU 搞崩了，已自动退回'
              : '近期 GPU 崩溃自动熔断') +
          '），点下方「退出兼容模式」即可恢复。'
        : isCompatPendingApply
          ? '兼容模式已退出，正在重新应用画质，稍候即可。'
          : isBelowConfigured
            ? // 配置要求更高但没拿到：只可能是舞台还没应用新设置。
              '画质正在应用（配置要求 ' +
              plannedRatio.toFixed(2).replace(/0$/, '') +
              '×，实测 ' +
              ratioText +
              '），稍候自动刷新。'
            : isSofterThanScreen
              ? Math.min(screenRatio, 2) > plannedRatio + 0.05
                ? '低于屏幕分辨率，细线会偏软：把渲染分辨率调到「标准 100%」可恢复' +
                  (screenRatio <= 1.5
                    ? '；想进一步超采样可选「高清 150%」。'
                    : '（2× 及以上屏 100% 已是屏幕原生像素，150% 受 2× 上限限制不会增加像素）。')
                : '低于屏幕分辨率，细线会偏软：已到 2× 像素比上限，继续调高渲染分辨率不会增加像素。'
              : hasNoSuperSampling
                ? configuredScale > 1
                  ? // 已经是 150% 还停在同一档：再往上调也不会更清晰，别让用户白试。
                    '已到 2× 上限（继续调高渲染分辨率不会再增加像素）。'
                  : screenRatio > 1.2
                    ? '100% 已是屏幕原生分辨率（屏幕 ' +
                      screenRatio.toFixed(2).replace(/\.?0+$/, '') +
                      '×，无超采样）；在这块屏上「高清 150%」受 2× 上限限制，不会增加像素。'
                    : '与屏幕像素相同、没有超采样；想更锐利可把渲染分辨率调到「高清 150%」。'
                : '')
    // 说明文字与按钮永远一起更新：状态只有一个真源，避免两者说法打架。
    syncClarityActionUi?.()
    return isBelowConfigured || isCompatPendingApply
  }
  renderScaleSection.append(renderRatioNoteElement)
  /** 说明文字返回值 = 「舞台还没应用到位」，供初始化时决定是否立刻开始收敛轮询。 */
  const isClarityStatePending = refreshRenderRatioNote()
  /**
   * 要求舞台立刻按当前开关重算像素比。
   *
   * 为什么不能只靠 localStorage：舞台是**另一个文档**，理论上 `storage` 事件会通知它，
   * 但实测这条链路并不可靠（同一事件能被注入的探针收到，画质却不重算），退出兼容模式
   * 后会拖到下一次外观同步（约 10s）才变清晰。显式发一条协议消息是确定性的做法；
   * 消息到不了（舞台还没挂载 / 跨源）时轮询仍会兜底。
   */
  const requestStageRenderQualityRefresh = () => {
    try {
      const stageFrame = document.querySelector<HTMLIFrameElement>('.hb-component-interaction3d iframe.i3d-frame')
      stageFrame?.contentWindow?.postMessage({ channel: 'hb-i3d-v1', type: 'render-quality' }, location.origin)
    } catch {
      /* 跨源 / 已卸载：交给轮询兜底，不该因为通知失败阻断按钮逻辑 */
    }
  }
  /**
   * 等舞台「收敛」到目标像素比，期间持续回读。
   *
   * 为什么不能用固定几次延时：从「写开关」到「画布真的换尺寸」中间还隔着一次 resize
   * 与 render，实测要 1–10s 且不稳定。固定 `[800, 3000, 6200]` 三次采样会**错过**
   * 收敛时刻，说明文字就永久停在「实测 1.0×」——用户以为按钮没生效。
   *
   * @param targetRatio 期望像素比；传 `null` 表示「不知道目标，只观察一段固定窗口」
   *   （舞台自己触发熔断时用）。命中目标即停，另有 12s 上限。
   * @param nudgeStage 未收敛时是否每轮再提醒舞台一次。`render-quality` 消息会与
   *   localStorage 写入抢跑（舞台可能在世界还没写入完时就算完），单发一次约 3s 才
   *   生效；每轮重发能把延迟压到亚秒级，且天然有界（跟着轮询一起停）。
   */
  const pollRenderRatioUntilSettled = (targetRatio: number | null, nudgeStage = false) => {
    const startedAt = performance.now(),
      // 没有目标值时按固定 5s 观察窗处理：足够覆盖一次 resize + render。
      deadlineMs = targetRatio === null ? 5000 : 12000
    // 提醒是有代价的（舞台要整帧重绘一次），只发前几次就够破掉竞态，之后安静地观察。
    const MAX_NUDGES = 4
    let nudgeCount = 0
    const pollStep = () => {
      if (inspectorAbortController.signal.aborted) return
      if (!renderRatioNoteElement.isConnected) {
        inspectorAbortController.abort()
        return
      }
      refreshRenderRatioNote()
      const { liveRatio } = inspectStagePixelRatio(),
        reachedTarget = targetRatio !== null && Math.abs(liveRatio - targetRatio) <= 0.05
      if (reachedTarget || performance.now() - startedAt >= deadlineMs) return
      nudgeStage && nudgeCount < MAX_NUDGES && (nudgeCount++, requestStageRenderQualityRefresh())
      scheduleInspectorTimeout(pollStep, 400)
    }
    scheduleInspectorTimeout(pollStep, 400)
  }
  /**
   * 订阅「兼容模式状态被舞台侧改动」。
   *
   * 为什么需要：熔断是**舞台**在崩溃后自己写 localStorage 决定的，面板当时已经渲染完，
   * 按钮状态还停在上一次的判定上 —— 实测「面板开着时触发熔断」不会出现「退出兼容模式」
   * 按钮，用户完全没有出口。`storage` 事件只在**其它**文档写入时触发，正好覆盖这种情况
   * （面板自己写的由按钮逻辑就地刷新，不依赖它）。
   *
   * 面板每次重渲染都会重建这些节点并整批 `replaceChildren()`，所以在回调里检测
   * `isConnected` 并自摘监听，避免每渲染一次泄漏一个 window 监听。
   */
  const subscribeCompatStateChange = () => {
    const handleStorage = (storageEvent: StorageEvent) => {
      if (inspectorAbortController.signal.aborted) return
      if (!renderRatioNoteElement.isConnected) {
        inspectorAbortController.abort()
        return
      }
      const changedKey = storageEvent.key
      // `key === null` 是 `localStorage.clear()`；其余只关心兼容模式那几个键。
      if (changedKey !== null && !changedKey.startsWith('homeos.studio.gpu-')) return
      // 舞台的 `storage` 监听不可靠（见 `refreshRenderQuality` 的注释），由面板显式
      // 要求它重算；否则「状态已改、画面没变」会一直挂着。
      requestStageRenderQualityRefresh()
      refreshRenderRatioNote()
      // 舞台收到开关后还要一次 resize + render 才会体现在画布尺寸上，
      // 此刻实测值多半还是旧的：观察一小段窗口，等它收敛到新状态。
      pollRenderRatioUntilSettled(null, true)
    }
    // 监听随 inspectorAbortController 生命周期统一卸载：重渲染 / 面板卸载后不再残留 window 监听。
    window.addEventListener('storage', handleStorage, { signal: inspectorAbortController.signal })
  }
  subscribeCompatStateChange()
  /**
   * 首次渲染就可能抓到「舞台还没应用完」的瞬间值（面板先于舞台 iframe 完成首次 layout）。
   * 那时若不管，说明文字会**永久**停在「实测 1.0×」——实测舞台早已是 2.0×，面板却在骗人。
   * 固定延时救不了这种竞态，所以发现待应用就自己进入收敛轮询。
   */
  isClarityStatePending && pollRenderRatioUntilSettled(null, true)
  /**
   * 「清晰度」唯一动作按钮。
   *
   * 为什么必须**先算状态再决定按钮**，而不是写死一个「还原完整画质」：
   *
   * 1. **无事可做时不能可点**。渲染分辨率已经 ≥100% 且像素比已到配置上限时，
   *    「还原完整画质」点了没有任何可见变化，属于骗点击。
   * 2. **无事可做时更不能写状态**。旧实现在判定之前就调 `requestCompatRestore()`，
   *    会在健康状态写入「退出兼容模式」时间点并**开启 60s 观察期**；期间一次正常的
   *    瞬时上下文丢失（睡眠唤醒 / 切显示器）就会被判成「恢复失败」，把画质自动压掉
   *    30 分钟 —— 点一个无操作按钮换来半小时低画质，是最糟的一类副作用。
   * 3. **两个语义不能混在一个按钮里**。「退出 GPU 兼容模式」（渲染安全状态）与
   *    「把渲染分辨率补回 100%」（用户自己的画质选择）是两件事，按优先级只做一件。
   */
  const resolveClarityAction = () => {
    const { configuredScale, liveRatio, plannedRatio } = inspectStagePixelRatio(),
      compatReason = describeCompatState(),
      isCompatCapped = plannedRatio - liveRatio > 0.05 && compatReason !== null
    if (isCompatCapped) return { kind: 'exit-compat' as const }
    // 低于 100% 是用户为性能主动降过的档；恢复清晰度就是把它补回 100%，需二次确认。
    if (configuredScale < 1) return { kind: 'raise-scale' as const }
    return { kind: 'none' as const }
  }
  const restoreClarityButton = createElement('button', 'inspector-secondary-button', '')
  restoreClarityButton.type = 'button'
  const syncRestoreClarityButton = () => {
    const action = resolveClarityAction(),
      isCoolingDown = isCompatRestoreCoolingDown()
    // 无事可做：直接隐藏。留一个点了没反应的按钮比不显示它更糟。
    if (action.kind === 'none') {
      restoreClarityButton.hidden = true
      restoreClarityButton.disabled = true
      return
    }
    restoreClarityButton.hidden = false
    // 冷却期内「退出兼容模式」点了也会立刻被熔断打回，先禁掉并说明原因。
    restoreClarityButton.disabled = isViewEditing || (action.kind === 'exit-compat' && isCoolingDown)
    restoreClarityButton.dataset.clarityAction = action.kind
    if (action.kind === 'exit-compat') {
      restoreClarityButton.textContent = isCoolingDown
        ? '退出兼容模式（上次恢复后 GPU 崩了，稍后再试）'
        : '退出兼容模式'
      restoreClarityButton.title = '关闭 3D 兼容模式，像素比 / 反射 / 阴影图恢复满档。'
      return
    }
    restoreClarityButton.textContent = '补回清晰度（渲染分辨率 100%）'
    restoreClarityButton.title = '把渲染分辨率从当前档位补回 100%（清晰优先）。'
  }
  syncRestoreClarityButton()
  // 交给说明文字统一驱动（见 `syncClarityActionUi` 的注释）。
  syncClarityActionUi = syncRestoreClarityButton
  restoreClarityButton.addEventListener('click', async () => {
    if (programmaticControlSet.has(renderScaleSelect)) return
    // 点击瞬间重新判定：面板可能在别处被改过（搜索跳转 / 撤销），不能信渲染时算出的旧结论。
    const action = resolveClarityAction()
    if (action.kind === 'none') return
    if (action.kind === 'exit-compat') {
      // 只有确认「兼容模式真的在压像素比」时才写状态：写它会开启 60s 观察期，
      // 期间一次正常瞬时丢失就会被判成恢复失败（见 resolveClarityAction 的注释）。
      requestCompatRestore()
      // 刻意**不**把按钮置 disabled：这个动作是幂等的，而禁用后一旦轮询提前结束
      // （面板重渲染 / 舞台没收敛），按钮会永久停在灰态，用户再点也毫无反应。
      // 状态刷新交给说明文字那条链路。
      // 先显式让舞台重算（确定路径），再轮询兜底到画布真的换完尺寸。
      requestStageRenderQualityRefresh()
      pollRenderRatioUntilSettled(inspectStagePixelRatio().plannedRatio, true)
      return
    }
    const currentRenderScale = Number(renderScaleSelect.value) || Number(properties.renderScale ?? 0.8)
    if (currentRenderScale >= 1) return
    restoreClarityButton.disabled = true
    try {
      ;(await confirmChangeWithWarning({
        renderScale: 1,
      })) &&
        (await commitChange({
          properties: {
            renderScale: 1,
          },
        }))
    } finally {
      // 提交后舞台会按新分辨率重算像素比；同样轮询到收敛，别再用固定延时。
      pollRenderRatioUntilSettled(null, true)
    }
  })
  renderScaleSection.append(restoreClarityButton)
  const motionResolutionSection = createSection('转动分辨率'),
    motionResolutionGridElement = createElement('div', 'inspector-grid two-columns'),
    motionModeSelect = createElement('select'),
    motionScaleInput = createElement('input')
  let motionRenderScale =
      typeof properties.motionRenderScale == 'number' && Number.isFinite(properties.motionRenderScale)
        ? Math.max(0.25, Math.min(1, properties.motionRenderScale))
        : null,
    lastMotionRenderScale = motionRenderScale ?? 0.75
  for (const [motionModeValue, motionModeLabel] of [
    ['auto', '自动'],
    ['custom', '自定义'],
  ]) {
    const motionModeOptionElement = createElement('option', '', motionModeLabel)
    motionModeOptionElement.value = motionModeValue
    motionModeSelect.append(motionModeOptionElement)
  }
  motionModeSelect.name = 'i3d-motion-resolution-mode'
  motionModeSelect.setAttribute('aria-label', '转动分辨率调整方式')
  Object.assign(motionScaleInput, {
    name: 'i3d-motion-render-scale',
    type: 'number',
    min: '25',
    max: '100',
    step: '1',
  })
  motionScaleInput.setAttribute('aria-label', '转动分辨率百分比')
  const syncMotionResolutionControls = () => {
      setControlValue(motionModeSelect, motionRenderScale === null ? 'auto' : 'custom')
      motionModeSelect.disabled = isViewEditing
      motionScaleInput.disabled = isViewEditing || motionRenderScale === null
      motionScaleInput.value = String(Math.round(lastMotionRenderScale * 100))
    },
    commitMotionRenderScale = async (nextMotionScale: any) => {
      motionModeSelect.disabled = motionScaleInput.disabled = true
      try {
        ;(await confirmChangeWithWarning({
          motionRenderScale: nextMotionScale,
        })) &&
          (await commitChange({
            properties: {
              motionRenderScale: nextMotionScale,
            },
          }),
          (motionRenderScale = nextMotionScale),
          nextMotionScale !== null && (lastMotionRenderScale = nextMotionScale))
      } catch (motionScaleError: any) {
        editorOptions.onError?.(motionScaleError)
      } finally {
        syncMotionResolutionControls()
      }
    }
  motionModeSelect.addEventListener('change', () => {
    programmaticControlSet.has(motionModeSelect) ||
      motionModeSelect.disabled ||
      commitMotionRenderScale(motionModeSelect.value === 'auto' ? null : lastMotionRenderScale)
  })
  motionScaleInput.addEventListener('change', () => {
    if (motionScaleInput.disabled) return
    const typedMotionPercent = motionScaleInput.value.trim() === '' ? NaN : Number(motionScaleInput.value)
    if (!Number.isFinite(typedMotionPercent)) {
      syncMotionResolutionControls()
      return
    }
    commitMotionRenderScale(Math.max(25, Math.min(100, Math.round(typedMotionPercent))) / 100)
  })
  createLabeledField(motionResolutionGridElement, '调整方式', motionModeSelect)
  createLabeledField(motionResolutionGridElement, '转动比例（%）', motionScaleInput)
  motionResolutionSection.append(motionResolutionGridElement)
  syncMotionResolutionControls()
  const motionResolutionNote = createElement(
    'p',
    'inspector-section-note',
    '按静止分辨率计算，停止转动后恢复。100% 不降清晰度。',
  )
  motionResolutionSection.append(motionResolutionNote)
  const groundReflectionSection = createSection('地面反射')
  groundReflectionSection.classList.add('i3d-reflection-section')
  let groundReflectionSettings = normalizeGroundReflection(properties.groundReflection)
  const reflectionModeSelect = createElement('select'),
    reflectionResolutionSelect = createElement('select')
  reflectionModeSelect.name = 'i3d-reflection-mode'
  reflectionModeSelect.setAttribute('aria-label', '地面反射范围')
  reflectionResolutionSelect.name = 'i3d-reflection-resolution'
  reflectionResolutionSelect.setAttribute('aria-label', '反射清晰度')
  for (const [reflectionModeValue, reflectionModeLabel] of [
    ['off', '关闭'],
    ['inside', '室内'],
    ['outside', '室外'],
    ['all', '室内＋室外'],
  ]) {
    const reflectionModeOptionElement = createElement('option', '', reflectionModeLabel)
    reflectionModeOptionElement.value = reflectionModeValue
    reflectionModeSelect.append(reflectionModeOptionElement)
  }
  for (const [reflectionResolutionValue, reflectionResolutionLabel] of [
    [256, '低'],
    [512, '中'],
    [768, '高'],
    [1024, '超高'],
  ]) {
    const reflectionResolutionOptionElement = createElement('option', '', reflectionResolutionLabel)
    reflectionResolutionOptionElement.value = String(reflectionResolutionValue)
    reflectionResolutionSelect.append(reflectionResolutionOptionElement)
  }
  reflectionModeSelect.value = groundReflectionSettings.mode
  reflectionResolutionSelect.value = String(groundReflectionSettings.resolution)
  const reflectionOptionsElement = createElement('div', 'i3d-reflection-options')
  createLabeledField(reflectionOptionsElement, '范围', reflectionModeSelect)
  createLabeledField(reflectionOptionsElement, '清晰度', reflectionResolutionSelect)
  const reflectionStrengthSettingElement = createElement('div', 'i3d-vignette-setting'),
    reflectionStrengthInput = createElement('input'),
    reflectionStrengthOutputElement = createElement('output')
  Object.assign(reflectionStrengthInput, {
    name: 'i3d-reflection-strength',
    type: 'range',
    min: '0',
    max: '45',
    step: '1',
    value: String(Math.round(groundReflectionSettings.strength * 100)),
  })
  reflectionStrengthInput.setAttribute('aria-label', '反射强度')
  reflectionStrengthOutputElement.textContent = reflectionStrengthInput.value + '%'
  /* 滑条填充 = `--progress-pct`，初值、禁用态恢复、拖动三处都要同步。 */
  syncHtmlRangeProgress(reflectionStrengthInput)
  reflectionStrengthSettingElement.append(reflectionStrengthInput, reflectionStrengthOutputElement)
  groundReflectionSection.append(reflectionOptionsElement)
  createLabeledField(groundReflectionSection, '强度', reflectionStrengthSettingElement)
  const syncReflectionControls = () => {
      reflectionModeSelect.disabled = isViewEditing
      reflectionResolutionSelect.disabled = reflectionStrengthInput.disabled =
        isViewEditing || groundReflectionSettings.mode === 'off'
    },
    commitGroundReflection = async (changeEvent: any) => {
      if (programmaticControlSet.has(changeEvent?.target)) return
      const nextGroundReflection = normalizeGroundReflection({
        mode: reflectionModeSelect.value,
        resolution: Number(reflectionResolutionSelect.value),
        strength: Number(reflectionStrengthInput.value) / 100,
      })
      setControlValue(reflectionModeSelect, groundReflectionSettings.mode)
      setControlValue(reflectionResolutionSelect, groundReflectionSettings.resolution)
      reflectionStrengthInput.value = String(Math.round(groundReflectionSettings.strength * 100))
      reflectionStrengthOutputElement.textContent = reflectionStrengthInput.value + '%'
      syncHtmlRangeProgress(reflectionStrengthInput)
      reflectionModeSelect.disabled = reflectionResolutionSelect.disabled = reflectionStrengthInput.disabled = true
      try {
        if (
          !(await confirmChangeWithWarning({
            groundReflection: nextGroundReflection,
          }))
        )
          return
        await commitChange({
          properties: {
            groundReflection: {
              ...nextGroundReflection,
            },
          },
        })
      } finally {
        reflectionModeSelect.disabled = isViewEditing
        syncReflectionControls()
      }
    }
  reflectionModeSelect.addEventListener('change', commitGroundReflection)
  reflectionResolutionSelect.addEventListener('change', commitGroundReflection)
  reflectionStrengthInput.addEventListener('input', () => {
    syncHtmlRangeProgress(reflectionStrengthInput),
      (reflectionStrengthOutputElement.textContent = reflectionStrengthInput.value + '%')
  })
  reflectionStrengthInput.addEventListener('change', commitGroundReflection)
  syncReflectionControls()
  const popupSettingsSection = createElement('section', 'inspector-section i3d-popup-settings'),
    popupLayout = structuredClone(properties.popupLayout || {}),
    /* 不透明度是**组件级**属性（不属于某个预设），但两个预设的布局预览都按它作画，
       所以放在循环外共用：位置拖动 / 数字输入的每次 preview 都带上它。 */
    readPopupOpacity = () =>
      Number.isFinite(properties.popupOpacity) ? Math.max(0, Math.min(100, properties.popupOpacity)) : 74
  let popupOpacityPercent = readPopupOpacity()
  const popupPresetSyncByKey = new Map<string, (state: { x?: number; y?: number }) => void>(),
    popupPresetDragControlsByKey = new Map<string, { button: HTMLButtonElement; note: HTMLElement }>()
  /** 3D 画布拖动弹窗结束：回写当前预设的横 / 纵百分比，并同步下面的输入框。 */
  function handlePopupEditEvent(editEvent: any) {
    if (editEvent?.action === 'popup-preset-editing-state') {
      // 关闭预览 / Esc / 切换预设时，运行时结束了拖拽态：原地还原按钮与说明，避免停留在「完成调整」。
      const presetControls = popupPresetDragControlsByKey.get(String(editEvent.preset || ''))
      if (!presetControls) return
      const editingActive = editEvent.active === true
      presetControls.button.textContent = editingActive ? '完成调整' : '在画布上拖拽调整'
      presetControls.button.classList.toggle('primary', editingActive)
      presetControls.button.setAttribute('aria-pressed', String(editingActive))
      presetControls.note.hidden = !editingActive
      presetControls.note.textContent =
        '在画布上拖动弹窗即可调整位置，松手后会写进下面的横向 / 纵向百分比；再点一次上方按钮结束调整。'
      return
    }
    if (editEvent?.action !== 'popup-preset-position') return
    const syncPreset = popupPresetSyncByKey.get(String(editEvent.preset || ''))
    if (!syncPreset) return
    if (Number.isFinite(editEvent.x) && Number.isFinite(editEvent.y))
      syncPreset({ x: Number(editEvent.x), y: Number(editEvent.y) })
  }
  if (editorView) bindPopupEditEvents(targetComponent.id, editorView, handlePopupEditEvent)
  for (const [popupPresetKey, popupPresetLabel] of [
    ['general', '通用弹窗'],
    ['camera', '摄像头弹窗'],
  ]) {
    const popupGroupSection = createElement('section', 'i3d-popup-setting-group'),
      popupHeadingElement = createElement('div', 'i3d-popup-setting-heading'),
      popupHeadingTitleElement = createElement('h4', '', popupPresetLabel),
      popupPresetConfig: PopupPresetConfig = {
        scale: 1,
        ...popupLayout[popupPresetKey],
      },
      activeEditorView = () => getInteraction3dEditorView(targetComponent.id),
      isPopupPresetEditing = () =>
        activeEditorView()?.popupEditing === true && activeEditorView()?.popupEditingPreset === popupPresetKey,
      previewPopupLayout = (
        previewLayout: Record<string, any> = { ...popupPresetConfig, opacity: popupOpacityPercent },
        previewOptions: { showHeightLimit?: boolean } = {},
      ) => {
        isViewEditing || activeEditorView()?.previewPopupLayout?.(popupPresetKey, { ...previewLayout }, previewOptions)
      }
    let popupCustomEnabled =
      typeof popupPresetConfig.custom === 'boolean'
        ? popupPresetConfig.custom
        : Number(popupPresetConfig.scale) !== 1 ||
          Number.isFinite(popupPresetConfig.maxHeight) ||
          Number.isFinite(popupPresetConfig.x) ||
          Number.isFinite(popupPresetConfig.y)
    const previewPopupButton = createElement('button', 'secondary-button', '预览')
    previewPopupButton.type = 'button'
    previewPopupButton.disabled = isViewEditing
    previewPopupButton.setAttribute('aria-label', '预览' + popupPresetLabel)
    previewPopupButton.addEventListener('click', () => previewPopupLayout())
    popupHeadingElement.append(popupHeadingTitleElement, previewPopupButton)
    popupGroupSection.append(popupHeadingElement)
    popupSettingsSection.append(popupGroupSection)
    const dragPopupButton = createElement(
      'button',
      isPopupPresetEditing() ? 'primary' : '',
      isPopupPresetEditing() ? '完成调整' : '在画布上拖拽调整',
    )
    dragPopupButton.type = 'button'
    dragPopupButton.disabled = !properties.sceneId || isViewEditing
    dragPopupButton.setAttribute('aria-pressed', String(isPopupPresetEditing()))
    const dragPopupNoteElement = createElement('p', 'inspector-section-note')
    dragPopupNoteElement.hidden = !isPopupPresetEditing()
    dragPopupNoteElement.textContent =
      '在画布上拖动弹窗即可调整位置，松手后会写进下面的横向 / 纵向百分比；再点一次上方按钮结束调整。'
    const dragPopupRowElement = createElement('div', 'i3d-navigation-drag-row')
    dragPopupRowElement.append(dragPopupButton)
    popupGroupSection.append(dragPopupRowElement, dragPopupNoteElement)
    popupPresetDragControlsByKey.set(popupPresetKey, { button: dragPopupButton, note: dragPopupNoteElement })
    const popupCustomToggleElement = createElement('input')
    Object.assign(popupCustomToggleElement, {
      name: 'i3d-popup-' + popupPresetKey + '-custom',
      type: 'checkbox',
      checked: popupCustomEnabled,
      disabled: isViewEditing,
    })
    popupCustomToggleElement.setAttribute('aria-label', popupPresetLabel + '自定义大小与位置')
    createLabeledField(popupGroupSection, '自定义大小与位置', popupCustomToggleElement)
    // `createLabeledField` 返回的是控件（input）本身；开关样式必须挂在包裹它的 `<label>` 上，
    // 否则 label 退化成 `.inspector-section label` 的纵向栅格，复选框被拉成整行大方块。
    popupCustomToggleElement.parentElement!.className = 'i3d-setting-toggle i3d-view-toggle'
    const popupLayoutHintElement = createElement(
      'p',
      'i3d-popup-layout-hint',
      '自动适配画布，最大高度为画布的 75%，长内容内部滚动。',
    )
    popupGroupSection.append(popupLayoutHintElement)
    const popupCustomControlsElement = createElement('div', 'i3d-popup-custom-controls')
    popupGroupSection.append(popupCustomControlsElement)
    const popupPositionElement = createElement('div', 'i3d-popup-position'),
      popupPositionInputsByAxis: Record<string, DomControl> = {},
      popupPositionOutputsByAxis: Record<string, DomControl> = {},
      popupScaleInput = createElement('input'),
      popupScaleOutputElement = createElement('output'),
      popupMaxHeightInput = createElement('input'),
      popupMaxHeightOutputElement = createElement('output')
    const commitPopupLayout = (previewOptions: { showHeightLimit?: boolean } = {}) => {
      previewPopupLayout({ ...popupPresetConfig, opacity: popupOpacityPercent }, previewOptions)
      popupLayout[popupPresetKey] = {
        ...popupPresetConfig,
      }
      commitChange({
        properties: {
          popupLayout: structuredClone(popupLayout),
        },
      })
    }
    const syncPopupPresetInputs = () => {
      popupCustomToggleElement.checked = popupCustomEnabled
      popupCustomControlsElement.hidden = !popupCustomEnabled
      popupLayoutHintElement.textContent = popupCustomEnabled
        ? '大小和位置实时预览；内容超过最大高度时内部滚动。'
        : '自动适配画布，最大高度为画布的 75%，长内容内部滚动。'
      const popupCustomControlsDisabled = isViewEditing || !popupCustomEnabled
      popupScaleInput.disabled = popupCustomControlsDisabled
      popupMaxHeightInput.disabled = popupCustomControlsDisabled
      popupScaleInput.value = String(Math.round((popupPresetConfig.scale ?? 1) * 100))
      popupScaleOutputElement.textContent = popupScaleInput.value + '%'
      syncHtmlRangeProgress(popupScaleInput)
      popupMaxHeightInput.value = String(popupPresetConfig.maxHeight ?? 75)
      popupMaxHeightOutputElement.textContent = popupMaxHeightInput.value + '%'
      syncHtmlRangeProgress(popupMaxHeightInput)
      for (const [popupAxisKey, popupAxisDefault] of [
        ['x', 100],
        ['y', 0],
      ] as const) {
        const popupAxisInput = popupPositionInputsByAxis[popupAxisKey],
          popupAxisOutput = popupPositionOutputsByAxis[popupAxisKey]
        popupAxisInput.value = String(popupPresetConfig[popupAxisKey] ?? popupAxisDefault)
        popupAxisOutput.textContent = popupAxisInput.value + '%'
        Object.assign(popupAxisInput, { disabled: popupCustomControlsDisabled })
        syncHtmlRangeProgress(popupAxisInput as any)
      }
    }
    popupCustomToggleElement.addEventListener('change', () => {
      if (popupCustomToggleElement.disabled) return
      popupCustomEnabled = popupCustomToggleElement.checked
      popupPresetConfig.custom = popupCustomEnabled
      if (popupCustomEnabled) {
        popupPresetConfig.x = Number(popupPositionInputsByAxis.x.value)
        popupPresetConfig.y = Number(popupPositionInputsByAxis.y.value)
        popupPresetConfig.scale = Math.max(50, Math.min(1000, Number(popupScaleInput.value) || 100)) / 100
        popupPresetConfig.maxHeight = Math.max(30, Math.min(95, Number(popupMaxHeightInput.value) || 75))
      }
      syncPopupPresetInputs()
      commitPopupLayout()
    })
    Object.assign(popupScaleInput, {
      name: 'i3d-popup-' + popupPresetKey + '-scale',
      type: 'range',
      min: '50',
      max: '1000',
      step: '5',
      value: String(Math.round((popupPresetConfig.scale ?? 1) * 100)),
      disabled: isViewEditing || !popupCustomEnabled,
    })
    popupScaleInput.setAttribute('aria-label', popupPresetLabel + '大小')
    popupScaleOutputElement.textContent = popupScaleInput.value + '%'
    syncHtmlRangeProgress(popupScaleInput)
    popupScaleInput.addEventListener('input', () => {
      if (popupScaleInput.disabled) return
      popupScaleOutputElement.textContent = popupScaleInput.value + '%'
      syncHtmlRangeProgress(popupScaleInput)
      previewPopupLayout({
        ...popupPresetConfig,
        scale: Math.max(0.5, Math.min(10, Number(popupScaleInput.value) / 100)),
        opacity: popupOpacityPercent,
      })
    })
    popupScaleInput.addEventListener('change', () => {
      if (popupScaleInput.disabled) return
      const typedPopupScale = Number(popupScaleInput.value)
      if (!Number.isFinite(typedPopupScale)) {
        popupScaleInput.value = String(Math.round((popupPresetConfig.scale ?? 1) * 100))
        return
      }
      popupPresetConfig.scale = Math.max(0.5, Math.min(10, typedPopupScale / 100))
      syncPopupPresetInputs()
      commitPopupLayout()
    })
    const popupScaleSettingElement = createElement('div', 'i3d-vignette-setting')
    popupScaleSettingElement.append(popupScaleInput, popupScaleOutputElement)
    createLabeledField(popupCustomControlsElement, '等比例大小', popupScaleSettingElement)
    Object.assign(popupMaxHeightInput, {
      name: 'i3d-popup-' + popupPresetKey + '-max-height',
      type: 'range',
      min: '30',
      max: '95',
      step: '5',
      value: String(popupPresetConfig.maxHeight ?? 75),
      disabled: isViewEditing || !popupCustomEnabled,
    })
    popupMaxHeightInput.setAttribute('aria-label', popupPresetLabel + '最大高度')
    popupMaxHeightOutputElement.textContent = popupMaxHeightInput.value + '%'
    syncHtmlRangeProgress(popupMaxHeightInput)
    const previewPopupHeightDraft = (maxHeightValue: number) =>
      activeEditorView()?.previewPopupHeightDraft?.(
        popupPresetKey,
        { ...popupPresetConfig, opacity: popupOpacityPercent },
        maxHeightValue,
      ) || {
        ...popupPresetConfig,
        maxHeight: maxHeightValue,
      }
    popupMaxHeightInput.addEventListener('pointerdown', () => {
      if (popupMaxHeightInput.disabled) return
      previewPopupLayout(previewPopupHeightDraft(Math.max(30, Math.min(95, Number(popupMaxHeightInput.value) || 75))), {
        showHeightLimit: true,
      })
    })
    popupMaxHeightInput.addEventListener('input', () => {
      if (popupMaxHeightInput.disabled) return
      popupMaxHeightOutputElement.textContent = popupMaxHeightInput.value + '%'
      syncHtmlRangeProgress(popupMaxHeightInput)
      previewPopupLayout(previewPopupHeightDraft(Math.max(30, Math.min(95, Number(popupMaxHeightInput.value) || 75))), {
        showHeightLimit: true,
      })
    })
    popupMaxHeightInput.addEventListener('change', () => {
      if (popupMaxHeightInput.disabled) return
      const typedPopupMaxHeight = Number(popupMaxHeightInput.value)
      if (!Number.isFinite(typedPopupMaxHeight)) {
        popupMaxHeightInput.value = String(popupPresetConfig.maxHeight ?? 75)
        return
      }
      const clampedPopupMaxHeight = Math.max(30, Math.min(95, typedPopupMaxHeight))
      popupPresetConfig.maxHeight = clampedPopupMaxHeight
      Object.assign(popupPresetConfig, previewPopupHeightDraft(clampedPopupMaxHeight))
      syncPopupPresetInputs()
      commitPopupLayout({ showHeightLimit: true })
    })
    const popupMaxHeightSettingElement = createElement('div', 'i3d-vignette-setting')
    popupMaxHeightSettingElement.append(popupMaxHeightInput, popupMaxHeightOutputElement)
    createLabeledField(popupCustomControlsElement, '最大高度（占画布）', popupMaxHeightSettingElement)
    popupCustomControlsElement.append(popupPositionElement)
    for (const [popupAxisKey, popupAxisLabel, popupAxisDefault] of [
      ['x', '横向', 100],
      ['y', '纵向', 0],
    ]) {
      const popupAxisInput = createElement('input'),
        popupAxisOutput = createElement('output'),
        popupAxisSettingElement = createElement('div', 'i3d-vignette-setting')
      popupPositionInputsByAxis[popupAxisKey] = popupAxisInput
      popupPositionOutputsByAxis[popupAxisKey] = popupAxisOutput
      Object.assign(popupAxisInput, {
        name: 'i3d-popup-' + popupPresetKey + '-' + popupAxisKey,
        type: 'range',
        min: '0',
        max: '100',
        step: '1',
        value: String(popupPresetConfig[popupAxisKey] ?? popupAxisDefault),
        disabled: isViewEditing || !popupCustomEnabled,
      })
      popupAxisInput.setAttribute('aria-label', popupPresetLabel + (popupAxisKey === 'x' ? '横向位置' : '纵向位置'))
      popupAxisOutput.textContent = popupAxisInput.value + '%'
      syncHtmlRangeProgress(popupAxisInput)
      popupAxisInput.addEventListener('input', () => {
        if (popupAxisInput.disabled) return
        popupAxisOutput.textContent = popupAxisInput.value + '%'
        syncHtmlRangeProgress(popupAxisInput)
        previewPopupLayout({
          ...popupPresetConfig,
          [popupAxisKey]: Math.max(0, Math.min(100, Number(popupAxisInput.value) || 0)),
          opacity: popupOpacityPercent,
        })
      })
      popupAxisInput.addEventListener('change', () => {
        if (popupAxisInput.disabled) return
        const typedPopupPosition = Number(popupAxisInput.value)
        if (!Number.isFinite(typedPopupPosition)) {
          popupAxisInput.value = String(popupPresetConfig[popupAxisKey] ?? popupAxisDefault)
          return
        }
        popupPresetConfig[popupAxisKey] = Math.max(0, Math.min(100, typedPopupPosition))
        syncPopupPresetInputs()
        commitPopupLayout()
      })
      popupAxisSettingElement.append(popupAxisInput, popupAxisOutput)
      createLabeledField(popupPositionElement, popupAxisLabel, popupAxisSettingElement)
    }
    syncPopupPresetInputs()
    const resetPopupPresetButton = createElement('button', 'secondary-button', '恢复默认位置与大小')
    resetPopupPresetButton.type = 'button'
    resetPopupPresetButton.disabled = isViewEditing
    resetPopupPresetButton.setAttribute('aria-label', '恢复' + popupPresetLabel + '默认位置与大小')
    resetPopupPresetButton.addEventListener('click', () => {
      if (resetPopupPresetButton.disabled) return
      delete popupLayout[popupPresetKey],
        (popupPresetConfig.scale = 1),
        delete popupPresetConfig.x,
        delete popupPresetConfig.y,
        delete popupPresetConfig.maxHeight,
        delete popupPresetConfig.custom,
        (popupCustomEnabled = false),
        syncPopupPresetInputs(),
        previewPopupLayout(),
        commitChange({
          properties: {
            popupLayout: structuredClone(popupLayout),
          },
        })
    })
    popupGroupSection.append(resetPopupPresetButton)
    dragPopupButton.addEventListener('click', async () => {
      if (dragPopupButton.disabled) return
      dragPopupButton.disabled = true
      try {
        const activeView = await ensureEditorView()
        if (!activeView) return
        bindPopupEditEvents(targetComponent.id, activeView, handlePopupEditEvent)
        if (isPopupPresetEditing()) {
          await activeView.setPopupEditing?.(false)
        } else {
          await activeView.setPopupEditing?.(true, popupPresetKey)
          const previewOpened = activeView.previewPopupLayout?.(
            popupPresetKey,
            { ...popupPresetConfig, opacity: popupOpacityPercent },
            { showHeightLimit: true },
          )
          if (previewOpened === false) {
            await activeView.setPopupEditing?.(false)
            throw new Error('3D 画面正在其他调整模式中，请先结束后再试。')
          }
        }
        renderInteraction3dInspector(hostElement, targetComponent, editorOptions)
      } catch (popupEditingError: any) {
        dragPopupNoteElement.hidden = false
        dragPopupNoteElement.textContent = popupEditingError?.message || '弹窗位置调整暂时不可用，请稍后再试。'
      } finally {
        dragPopupButton.disabled = false
      }
    })
    popupPresetSyncByKey.set(popupPresetKey, (state) => {
      if (!Number.isFinite(state.x) || !Number.isFinite(state.y)) return
      popupCustomEnabled = true
      popupPresetConfig.custom = true
      popupPresetConfig.x = Math.max(0, Math.min(100, Number(state.x)))
      popupPresetConfig.y = Math.max(0, Math.min(100, Number(state.y)))
      syncPopupPresetInputs()
      commitPopupLayout()
    })
  }
  const closePopupPreviewButton = createElement('button', 'secondary-button i3d-popup-preview-close', '关闭预览')
  closePopupPreviewButton.type = 'button'
  closePopupPreviewButton.addEventListener('click', () =>
    getInteraction3dEditorView(targetComponent.id)?.closePopupLayoutPreview?.(),
  )
  popupSettingsSection.append(closePopupPreviewButton)
  /* 滑条值直接写入 `popupOpacity`，不做取反，与同面板「墙体透明度」（wallOpacity = 值 / 100，
   * tooltip「0% 全透明，100% 实心」）保持同一口径：填充段长度 = 滑条位置 = 弹窗实心程度。
   * 标签使用「弹窗不透明度」，避免被读成「数值越大越透明」。 */
  const popupTransparencySettingElement = createElement('div', 'i3d-vignette-setting'),
    popupTransparencyInput = createElement('input'),
    popupTransparencyOutputElement = createElement('output'),
    popupTransparency = popupOpacityPercent
  /**
   * 拖动途中就把值推给**已打开**的布局预览：预览面板底色走 `--i3d-panel-opacity`，
   * 与「等比例大小 / 位置」在 input 里调 previewPopupLayout 是同一个道理。
   * 只更新已有的预览（没开预览时是空操作），所以不必知道当前预览的是哪个预设。
   */
  const syncPopupPreviewOpacity = () => {
    isViewEditing || getInteraction3dEditorView(targetComponent.id)?.previewPopupOpacity?.(popupOpacityPercent)
  }
  if (
    (Object.assign(popupTransparencyInput, {
      name: 'i3d-popup-transparency',
      type: 'range',
      min: '0',
      max: '100',
      step: '1',
      value: String(popupTransparency),
    }),
    popupTransparencyInput.setAttribute('aria-label', '弹窗不透明度'),
    (popupTransparencyOutputElement.textContent = popupTransparency + '%'),
    syncHtmlRangeProgress(popupTransparencyInput),
    popupTransparencyInput.addEventListener('input', () => {
      popupOpacityPercent = Math.max(0, Math.min(100, Number(popupTransparencyInput.value) || 0))
      popupTransparencyOutputElement.textContent = popupTransparencyInput.value + '%'
      syncHtmlRangeProgress(popupTransparencyInput)
      syncPopupPreviewOpacity()
    }),
    popupTransparencyInput.addEventListener('change', () => {
      const typedPopupTransparency = Math.max(0, Math.min(100, Number(popupTransparencyInput.value)))
      Number.isFinite(typedPopupTransparency) &&
        ((popupOpacityPercent = typedPopupTransparency),
        (popupTransparencyInput.value = String(typedPopupTransparency)),
        (popupTransparencyOutputElement.textContent = popupTransparencyInput.value + '%'),
        syncHtmlRangeProgress(popupTransparencyInput),
        syncPopupPreviewOpacity(),
        commitChange({
          properties: {
            popupOpacity: typedPopupTransparency,
          },
        }))
    }),
    popupTransparencySettingElement.append(popupTransparencyInput, popupTransparencyOutputElement),
    (popupTransparencySettingElement.title = '0% 弹窗完全透明，100% 完全显示。'),
    createLabeledField(popupSettingsSection, '弹窗不透明度', popupTransparencySettingElement),
    isViewEditing)
  ) {
    for (const disabledSection of [
      layoutSection,
      lightsSection,
      environmentSection,
      devicesSection,
      vacuumSection,
      lightEffectsSection,
      displaySection,
      renderScaleSection,
      groundReflectionSection,
      popupSettingsSection,
    ])
      for (const disabledControl of disabledSection.querySelectorAll('input, select, button'))
        disabledControl.disabled = true
  }
  for (const categorySection of [lightsSection, environmentSection, devicesSection, vacuumSection, securitySection])
    categorySection.classList.add('i3d-category-entry')
  for (const inlineSection of [
    houseSection,
    layoutSection,
    lightsSection,
    environmentSection,
    devicesSection,
    vacuumSection,
    securitySection,
    lightEffectsSection,
    renderScaleSection,
  ])
    inlineSection.classList.add('i3d-inline-section')
  houseSection.classList.add('i3d-house-section')
  layoutSection.classList.add('i3d-placement-section')
  lightEffectsSection.classList.add('i3d-light-effects-row')
  lightingModeSelect.parentElement.children[0].hidden = true
  for (const inspectorSubsectionElement of [autoRotateSection, idleExitSection, iconVisibilitySection])
    inspectorSubsectionElement.classList.add('i3d-inspector-subsection')
  for (const [idleSubsectionElement, idleWaitElement] of [
    [idleExitSection, idleExitFieldsElement],
    [iconVisibilitySection, hideIconsFieldsElement],
  ]) {
    idleSubsectionElement.classList.add('i3d-idle-inline')
    idleWaitElement.classList.add('i3d-idle-wait')
    idleWaitElement.children[0].children[0].textContent = '秒'
  }
  idleExitToggleLabel.children[0].textContent = '闲置时退出聚焦'
  const behaviorRowElement = createElement('div', 'i3d-behavior-row i3d-inspector-subsection')
  idleExitSection.classList.remove('i3d-inspector-subsection')
  autoRotateSection.append(returnToDefaultLabel)
  behaviorRowElement.append(idleExitSection)
  behaviorSection.append(autoRotateSection, behaviorRowElement, iconVisibilitySection)
  /**
   * 分组徽标：只放**能确定的事实**，取不到就返回空串（宁可不显示，也不编一个数字）。
   *
   * 口径刻意保持保守：设备类只数数组型集合的条目数，画面效果读渲染分辨率档位，
   * 天气读是否绑定，弹窗读透明度百分比。
   */
  const inspectorGroupBadge = (groupKey: string): string => {
    if (groupKey === 'devices') {
      // 遍历 `environment` / `lights` / `devices` / `security` 下所有数组字段求和：
      // 显式列 20 多个集合键容易漏（新设备类型一加就失准），按结构数更稳。
      const containers = [
        properties.lights,
        properties.environment,
        properties.devices,
        properties.security,
      ] as unknown[]
      let configuredEntryCount = 0
      const sumArrayFields = (container: unknown) => {
        if (!container || typeof container !== 'object') return
        for (const [fieldKey, fieldValue] of Object.entries(container as Record<string, unknown>)) {
          // `curtainGroups` 只是成员的分组关系，成员自己已经在 `covers` 里数过一次。
          if (fieldKey === 'curtainGroups') continue
          Array.isArray(fieldValue) && (configuredEntryCount += fieldValue.length)
        }
      }
      for (const container of containers)
        Array.isArray(container) ? (configuredEntryCount += container.length) : sumArrayFields(container)
      return configuredEntryCount ? configuredEntryCount + ' 项' : ''
    }
    if (groupKey === 'appearance') {
      const renderScale = Number(properties.renderScale ?? 0.8)
      if (!Number.isFinite(renderScale) || renderScale === 1) return ''
      // 与「渲染分辨率」下拉同一套档位文案，去掉括号里的适用设备说明，只留档位名。
      return renderScale === 1.5
        ? '高清 150%'
        : renderScale === 0.8
          ? '均衡 80%'
          : renderScale === 0.75
            ? '均衡 75%'
            : renderScale === 0.5
              ? '流畅 50%'
              : renderScale === 0.25
                ? '低负载 25%'
                : renderScale + '×'
    }
    if (groupKey === 'weather') return resolveBoundWeatherEntityId(properties) ? '已绑定' : '未绑定'
    if (groupKey === 'popups') {
      const popupOpacity = Number(properties.popupOpacity)
      return Number.isFinite(popupOpacity) ? Math.round(popupOpacity) + '%' : ''
    }
    return ''
  }
  /**
   * 属性页分组（单开折叠）。
   *
   * 展开一组时关闭其余组：面板只有 400px 上下，两组同时展开会把后面的入口全推到折叠区外。
   * 同时把组记录进 `lastOpenInspectorGroupByComponent`，关掉检查器再点回来停在同一组。
   */
  const appendInspectorGroup = (groupKey: any, groupTitle: any, groupChildren: any) => {
    const groupMeta = INSPECTOR_GROUP_META[groupKey],
      detailsGroupElement = createElement('details', 'i3d-inspector-group')
    detailsGroupElement.dataset.inspectorGroup = groupKey
    detailsGroupElement.open = openStateByGroup.get(groupKey) ?? false
    // 图标走 mask：颜色交给 CSS（展开 / 收起各自上色），不用准备两套图。
    groupMeta &&
      detailsGroupElement.style.setProperty(
        '--i3d-inspector-group-icon',
        "url('" + INSPECTOR_GROUP_ICON_ROOT + groupMeta.icon + ".svg')",
      )
    detailsGroupElement.dataset.inspectorKeywords = [groupTitle, ...(groupMeta?.keywords || [])].join(' ')
    const groupSummaryElement = createElement('summary', '')
    groupSummaryElement.append(createElement('span', 'i3d-inspector-group-title', groupTitle))
    const groupBadgeText = inspectorGroupBadge(groupKey)
    groupBadgeText && groupSummaryElement.append(createElement('span', 'i3d-inspector-group-badge', groupBadgeText))
    detailsGroupElement.append(groupSummaryElement, ...groupChildren)
    // 只有一个子段的组（天气效果 / 弹窗大小与位置）内层 h3 与分组标题重复，隐藏它；
    // 多子段的组（设备配置 / 画面效果）保留 h3 —— 那时它是子段之间的分隔说明。
    groupChildren.length === 1 &&
      groupChildren[0]?.children?.[0]?.textContent?.trim() === String(groupTitle).trim() &&
      (groupChildren[0].children[0].hidden = true)
    interaction3dInspectorElement!.append(detailsGroupElement)
    detailsGroupElement.addEventListener('toggle', () => {
      if (detailsGroupElement.open) {
        lastOpenInspectorGroupByComponent.set(targetComponent.id, groupKey)
        for (const otherGroupElement of interaction3dInspectorElement!.querySelectorAll<HTMLDetailsElement>(
          'details[data-inspector-group]',
        ))
          otherGroupElement !== detailsGroupElement && otherGroupElement.open && (otherGroupElement.open = false)
      }
      // 弹层布局预览在收起时必须关掉，否则画面上留着一层没主人的预览。
      groupKey === 'popups' &&
        !detailsGroupElement.open &&
        detailsGroupElement.isConnected &&
        getInteraction3dEditorView(targetComponent.id)?.closePopupLayoutPreview?.()
    })
  }
  /** 把「多组展开」归一成「最多一组展开」：保留文档顺序里第一个展开的组。 */
  const enforceSingleOpenInspectorGroup = () => {
    const groupElements = [
        ...interaction3dInspectorElement!.querySelectorAll<HTMLDetailsElement>('details[data-inspector-group]'),
      ],
      openGroupElement = groupElements.find((groupElement) => groupElement.open)
    if (!openGroupElement) return
    lastOpenInspectorGroupByComponent.set(targetComponent.id, openGroupElement.dataset.inspectorGroup!)
    for (const otherGroupElement of groupElements)
      otherGroupElement !== openGroupElement && (otherGroupElement.open = false)
  }
  /**
   * 让「设备配置」这类入口行整行可点。
   *
   * 行内只有一个「配置xx」按钮，但用户会直接点左侧的「灯光 / 环境 / 设备」标签 ——
   * 那里原本没有点击处理，看起来就是「点了没反应」。这里把行上的点击转发给它自己的按钮；
   * 按钮 / 下拉 / 输入 / 标签自己会处理点击，不转发，避免点一次触发两回。
   */
  const bindCategoryRowClicks = () => {
    for (const categoryRowElement of interaction3dInspectorElement!.querySelectorAll<HTMLElement>(
      '.i3d-category-entry',
    )) {
      categoryRowElement.addEventListener('click', (rowClickEvent) => {
        const clickTarget = rowClickEvent.target
        if (!(clickTarget instanceof Element)) return
        if (clickTarget.closest('button, select, input, label, a, .custom-select')) return
        categoryRowElement.querySelector<HTMLElement>(':scope > button')?.click()
      })
    }
  }
  /**
   * 属性页顶部的搜索跳转条。
   *
   * 分组全是折叠的，找「渲染分辨率」「扫地机」这类设置要挨个点开。这里给一个输入框，
   * 按分组的标题 + 关键词（`data-inspector-keywords`）过滤并自动展开命中项。
   *
   * 查询串与焦点存模块级变量：本函数每次重渲染都会重建，节点上的 `value` 活不过一次保存。
   */
  const appendInspectorJumpBar = () => {
    const jumpBarElement = createElement('div', 'i3d-inspector-jump'),
      searchInputElement = createElement('input') as HTMLInputElement,
      clearButtonElement = createElement('button', '', '全部收起') as HTMLButtonElement,
      noMatchElement = createElement('p', 'i3d-inspector-jump-empty', '没有匹配的设置项')
    searchInputElement.type = 'search'
    searchInputElement.className = 'i3d-inspector-jump-input'
    searchInputElement.placeholder = '搜索设置项…'
    searchInputElement.setAttribute('aria-label', '搜索 3D 控件设置项')
    searchInputElement.value = inspectorJumpQuery
    clearButtonElement.type = 'button'
    clearButtonElement.className = 'i3d-inspector-jump-clear'
    clearButtonElement.title = '收起全部设置分组，并清空搜索'
    noMatchElement.hidden = true
    const groupElements = () => [
      ...interaction3dInspectorElement!.querySelectorAll<HTMLDetailsElement>('details[data-inspector-group]'),
    ]
    const applyQuery = (queryText: string) => {
      const normalizedQuery = queryText.trim().toLowerCase(),
        matchedGroupElements = groupElements().filter((groupElement) =>
          (groupElement.dataset.inspectorKeywords || '').toLowerCase().includes(normalizedQuery),
        )
      for (const groupElement of groupElements())
        groupElement.hidden = Boolean(normalizedQuery) && !matchedGroupElements.includes(groupElement)
      noMatchElement.hidden = !normalizedQuery || matchedGroupElements.length > 0
      if (!normalizedQuery) {
        // 清空搜索：恢复「上次展开的那一组」，其余保持收起。
        const rememberedOpenGroupKey = lastOpenInspectorGroupByComponent.get(targetComponent.id)
        for (const groupElement of groupElements())
          groupElement.open =
            Boolean(rememberedOpenGroupKey) && groupElement.dataset.inspectorGroup === rememberedOpenGroupKey
        return
      }
      // 命中：展开第一个匹配组，其余收起（单开）。
      matchedGroupElements.forEach((groupElement, index) => (groupElement.open = index === 0))
    }
    searchInputElement.addEventListener('input', () => {
      inspectorJumpQuery = searchInputElement.value
      inspectorJumpFocused = true
      applyQuery(inspectorJumpQuery)
    })
    searchInputElement.addEventListener('focus', () => {
      inspectorJumpFocused = true
    })
    searchInputElement.addEventListener('blur', () => {
      inspectorJumpFocused = false
    })
    // 搜索框长在 `<form id="selection-inspector">` 里：回车会触发表单提交（整页刷新）。
    searchInputElement.addEventListener('keydown', (keyboardEvent) => {
      keyboardEvent.key === 'Enter' && keyboardEvent.preventDefault()
    })
    clearButtonElement.addEventListener('click', () => {
      inspectorJumpQuery = ''
      searchInputElement.value = ''
      lastOpenInspectorGroupByComponent.delete(targetComponent.id)
      for (const groupElement of groupElements()) groupElement.open = false
      applyQuery('')
    })
    jumpBarElement.append(searchInputElement, clearButtonElement)
    interaction3dInspectorElement!.prepend(jumpBarElement, noMatchElement)
    /*
     吸顶偏移对齐「属性」标题的**实际**高度：标题行高由 eyebrow + h2 决定，
     两行 / 单行差十几像素，写死 52px 会让搜索条被标题压住一半。
     rAF 之后再量 —— 同步阶段新节点的布局还没落定。
     */
    const inspectorCardElement = interaction3dInspectorElement!.closest('.inspector-card') as HTMLElement | null
    inspectorCardElement &&
      requestAnimationFrame(() => {
        if (!jumpBarElement.isConnected) return
        const headingHeight = inspectorCardElement
          .querySelector(':scope > .section-heading')
          ?.getBoundingClientRect().height
        headingHeight && inspectorCardElement.style.setProperty('--i3d-inspector-heading-height', headingHeight + 'px')
      })
    // 重建后回灌查询串：先按查询过滤，再把焦点与光标还回去，否则输入一个字符就丢焦点。
    inspectorJumpQuery && applyQuery(inspectorJumpQuery)
    inspectorJumpFocused &&
      queueMicrotask(() => {
        if (!searchInputElement.isConnected) return
        searchInputElement.focus({ preventScroll: true })
        searchInputElement.setSelectionRange(inspectorJumpQuery.length, inspectorJumpQuery.length)
      })
  }
  // 3D 控件「检查失效配置」——异步核对楼层/模型引用，只在文档未被改动时写回。
  const appendRepairBindingsControl = () => {
    if (!editorOptions.onRepairBindings) return
    const repairBindingsButton = createElement('button', '', '检查失效配置')
    repairBindingsButton.type = 'button'
    // 按钮旁说明「检查会列出什么」，避免用户以为它会自动修好一切。
    repairBindingsButton.title = REPAIR_INSPECT_INTRO
    // 结果不是一行裸文本，而是 `.binding-repair-results` 容器（可放列表）。
    const repairBindingsResultsElement = createElement('div', 'binding-repair-results')
    repairBindingsResultsElement.setAttribute('role', 'status')
    repairBindingsResultsElement.dataset.bindingRepairResult = ''
    const repairBindingsResultElement = createElement('p', 'binding-repair-status')
    repairBindingsResultElement.hidden = true
    repairBindingsResultsElement.append(repairBindingsResultElement)
    repairBindingsResultsElement.hidden = true
    const setRepairBindingsResult = (resultMessage: string) => {
      if (
        interaction3dInspectorElement!.hidden ||
        interaction3dInspectorElement!.dataset.componentId !== targetComponent?.id ||
        interaction3dInspectorElement!.dataset.projectId !== (editorOptions.document?.projectId || '')
      )
        return
      const liveResultElement = interaction3dInspectorElement!.querySelector('[data-binding-repair-result]')
      if (!liveResultElement) return
      const liveStatusElement = liveResultElement.querySelector('.binding-repair-status') as HTMLElement | null
      const statusTarget = liveStatusElement ?? (liveResultElement as HTMLElement)
      statusTarget.textContent = resultMessage
      statusTarget.hidden = !resultMessage
      ;(liveResultElement as HTMLElement).hidden = !resultMessage
    }
    repairBindingsButton.addEventListener('click', async () => {
      repairBindingsButton.disabled = true
      setRepairBindingsResult('正在核对楼层和模型…')
      try {
        const removedBindingCount = await editorOptions.onRepairBindings()
        setRepairBindingsResult(
          removedBindingCount === null
            ? '已取消，配置保持不变。'
            : removedBindingCount
              ? repairResultMessage(removedBindingCount)
              : // 草稿本来就是干净的、而刚才那次保存被「3D 配置无效」拒掉时，
                // 提示要用户直接重试保存；只有从未失败过才说「没有发现失效配置」。
                saveRejectedByInteraction3d
                ? REPAIR_RETRY_SAVE_MESSAGE
                : '没有发现失效配置。',
        )
        // 检查已跑过一轮：无论结论如何，「保存被拒」这个上下文都用掉了。
        saveRejectedByInteraction3d = false
      } catch (repairBindingsError: any) {
        setRepairBindingsResult(repairBindingsError?.message || String(repairBindingsError))
      } finally {
        repairBindingsButton.disabled = false
      }
    })
    // 检查完的下一步是「应用列出的修复 → 修复并重新保存」两步动作。
    // 本项目把「应用」并入确认对话框（主按钮文案即「应用列出的修复」），所以这里
    // 不再放第二个按钮 —— 少一个入口比放一个没有处理器的按钮更诚实。
    interaction3dInspectorElement!.dataset.projectId = editorOptions.document?.projectId || ''
    // 上游把入口放在「户型」段里：与「重新载入户型」同一行并排，结果提示另起整行。
    // 挂到检查器根节点会落在所有分组之外，看起来像一条没归属的裸按钮。
    houseSection.append(repairBindingsButton, repairBindingsResultsElement)
  }
  /**
   * 分组顺序 = **结构 → 内容 → 呈现 → 取景 → 细节**。
   *
   * 单开折叠下一次只展开一组，所以顺序不解决「滚动」，解决的是**第一眼优先级**：
   * - 结构（户型与布局）：没选户型，后面全部无意义，必须第一；打开时显示的楼层 /
   *   分类本就是户型属性，作为组内子段跟着「户型」走，不再单开一组；
   * - 内容（设备配置）：3D 交互组件的存在意义就是控设备，紧跟户型；「57 项」徽标
   *   让人一眼看出配完没；
   * - 呈现（画面效果）：决定画面长什么样。**画面效果紧贴内容之后**，
   *   因为它是全组最高频的调整项（清晰度 / 光影 / 反射），不该被最大的那个组压到后面；
   * - 取景（视角与导航 / 天气效果）：相机是结构、天气是装饰，结构在前；
   * - 细节（弹窗大小与位置 / 交互行为）：改一次就长期不动，垫底。
   *
   * 搜索与「上次展开的组」都按 `groupKey` 记忆，不依赖这里的先后，所以重排是安全的。
   */
  appendInspectorGroup('layout', '户型与布局', [houseSection, layoutSection, displaySection, defaultDisplaySection])
  appendInspectorGroup('devices', '设备配置', [
    lightsSection,
    environmentSection,
    devicesSection,
    vacuumSection,
    securitySection,
    configurationEntryStatusElement,
  ])
  appendInspectorGroup('appearance', '画面效果', [
    ...(INTERACTION3D_LIGHTING_MODES.length > 1 ? [lightEffectsSection] : []),
    renderScaleSection,
    motionResolutionSection,
    groundReflectionSection,
  ])
  appendInspectorGroup('view', '视角与导航', [viewSection, navigationSection])
  appendInspectorGroup('weather', '天气效果', [weatherSection])
  appendInspectorGroup('popups', '弹窗大小与位置', [popupSettingsSection])
  behaviorSection.children[0].hidden = true
  appendInspectorGroup('interaction', '交互行为', [behaviorSection])
  appendRepairBindingsControl()
  // 单开归一：初始状态若是「多组展开」（比如切回旧状态），只留第一个展开的组。
  enforceSingleOpenInspectorGroup()
  bindCategoryRowClicks()
  appendInspectorJumpBar()
  sceneState.refresh()
  editorOptions.enhanceControls?.(interaction3dInspectorElement)
  interaction3dInspectorElement!.style.minHeight = previousMinHeight
  isSameComponentOpen &&
    ((hostElement.scrollTop = previousScrollTop),
    focusedControlName &&
      [...interaction3dInspectorElement!.querySelectorAll<DomControl>('input,select')]
        .find((focusCandidate) => focusCandidate.name === focusedControlName)
        ?.focus({
          preventScroll: true,
        }))
  !properties.sceneId && sceneState.state === 'idle' && loadScene()
}
