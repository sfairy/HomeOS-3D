/**
 * 检查器分组 / 搜索框 / 编辑事件订阅的**跨渲染状态**。
 *
 * 模块级存储，因检查器重渲染会 replaceChildren()，节点状态活不过一次保存。
 * 从 editor.ts 拆出：与具体分组内容无关，纯状态表 + 订阅去重逻辑。
 */
import { withRequestTimeout } from '../shared/util/request-timeout'

/** 分组图标的 SVG 根目录。故意写字面量而非 import runtime 常量，避免跨构建把 runtime 模块树拖进主应用产物。 */
export const INSPECTOR_GROUP_ICON_ROOT = '/api/v1/icons/asset/'

/** 「属性」页每个控件上次展开的分组。模块级存储，因检查器重渲染会 replaceChildren()，节点状态活不过一次保存。 */
export const lastOpenInspectorGroupByComponent = new Map<string, string>()

/** 属性页顶部搜索框的查询串与焦点状态。模块级存储，同上，搜索框容器会被重建，重建后回灌 value 与焦点。 */
export const inspectorJumpState = {
  query: '',
  focused: false,
  /** 上一次渲染的控件 id：换控件要清空搜索，否则「A 控件搜着扫地机」的查询串会带到 B 控件。 */
  lastComponentId: '',
}

/** 属性页 7 个分组的中文名、图标与搜索关键词（图标均来自本地 MDI 7.4.47 目录）。 */
export const INSPECTOR_GROUP_META: Readonly<Record<string, { icon: string; keywords: readonly string[] }>> =
  Object.freeze({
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

interface InspectorEditBinding {
  view: any
  handleEditEvent: any
  unsubscribe: any
  projectId: string
}

const navigationEditBindingByComponentId = new Map<any, InspectorEditBinding>()
const popupEditBindingByComponentId = new Map<any, InspectorEditBinding>()
const inspectorRemovalCleanupDocs = new WeakSet<object>()

function safelyUnsubscribe(binding: InspectorEditBinding | undefined) {
  try {
    binding?.unsubscribe?.()
  } catch {
    /* 清理路径异常隔离：单个订阅取消失败不能阻断其余释放 */
  }
}

function componentIdKeys(componentId: any): any[] {
  if (typeof componentId === 'string') return [componentId]
  const stringId = String(componentId)
  return stringId === componentId ? [componentId] : [componentId, stringId]
}

/** 导航位置（分类栏 / 楼层栏拖拽）的编辑事件订阅：按控件 id 去重，视图不变则只换处理器。 */
export function bindNavigationEditEvents(componentId: any, editorView: any, handleEditEvent: any, projectId = '') {
  const existingBinding = navigationEditBindingByComponentId.get(componentId)
  if (existingBinding && existingBinding.view === editorView) {
    existingBinding.handleEditEvent = handleEditEvent
    existingBinding.projectId = projectId || ''
    return
  }
  if (existingBinding) {
    navigationEditBindingByComponentId.delete(componentId)
    safelyUnsubscribe(existingBinding)
  }
  const navigationEditBinding: InspectorEditBinding = {
    view: editorView,
    handleEditEvent: handleEditEvent,
    unsubscribe: null,
    projectId: projectId || '',
  }
  navigationEditBindingByComponentId.set(componentId, navigationEditBinding)
  navigationEditBinding.unsubscribe = editorView?.subscribeEdit?.((editEvent: any) => {
    navigationEditBindingByComponentId.get(componentId)?.handleEditEvent?.(editEvent)
  })
}

/** 弹窗检查器专属的编辑事件订阅：与导航位置订阅各自独立，互不覆盖。 */
export function bindPopupEditEvents(componentId: any, editorView: any, handleEditEvent: any, projectId = '') {
  const existingBinding = popupEditBindingByComponentId.get(componentId)
  if (existingBinding && existingBinding.view === editorView) {
    existingBinding.handleEditEvent = handleEditEvent
    existingBinding.projectId = projectId || ''
    return
  }
  if (existingBinding) {
    popupEditBindingByComponentId.delete(componentId)
    safelyUnsubscribe(existingBinding)
  }
  const popupEditBinding: InspectorEditBinding = {
    view: editorView,
    handleEditEvent: handleEditEvent,
    unsubscribe: null,
    projectId: projectId || '',
  }
  popupEditBindingByComponentId.set(componentId, popupEditBinding)
  popupEditBinding.unsubscribe = editorView?.subscribeEdit?.((editEvent: any) => {
    popupEditBindingByComponentId.get(componentId)?.handleEditEvent?.(editEvent)
  })
}

/** 解绑单个控件的导航与弹窗编辑订阅（幂等，单个取消失败不影响其余）。 */
export function unbindInspectorComponent(componentId: any) {
  if (componentId === undefined || componentId === null) return
  for (const bindingMap of [navigationEditBindingByComponentId, popupEditBindingByComponentId]) {
    for (const key of componentIdKeys(componentId)) {
      const binding = bindingMap.get(key)
      if (!binding) continue
      bindingMap.delete(key)
      safelyUnsubscribe(binding)
    }
  }
}

/** 项目切换时解绑其他项目的编辑绑定，并清掉不属于当前项目的户型载入状态。 */
export function pruneInspectorStateForProject(activeProjectId: string) {
  const active = activeProjectId || ''
  for (const bindingMap of [navigationEditBindingByComponentId, popupEditBindingByComponentId]) {
    for (const [componentId, binding] of [...bindingMap.entries()]) {
      if ((binding.projectId || '') === active) continue
      bindingMap.delete(componentId)
      safelyUnsubscribe(binding)
    }
  }
  const prefix = active + '/'
  for (const key of [...sceneStateByKey.keys()]) {
    if (!key.startsWith(prefix)) sceneStateByKey.delete(key)
  }
}

/** 编辑器整体卸载时释放全部检查器绑定与本地状态。 */
export function disposeInspectorState() {
  for (const bindingMap of [navigationEditBindingByComponentId, popupEditBindingByComponentId]) {
    for (const [componentId, binding] of [...bindingMap.entries()]) {
      bindingMap.delete(componentId)
      safelyUnsubscribe(binding)
    }
  }
  sceneStateByKey.clear()
  lastOpenInspectorGroupByComponent.clear()
  inspectorJumpState.query = ''
  inspectorJumpState.focused = false
  inspectorJumpState.lastComponentId = ''
}

/** 订阅 3D 组件移除事件：移除后立即解绑其编辑订阅并清掉对应本地状态（同一文档只安装一次）。 */
export function installInspectorRemovalCleanup(ownerDocument: any) {
  if (
    !ownerDocument ||
    typeof ownerDocument.addEventListener !== 'function' ||
    inspectorRemovalCleanupDocs.has(ownerDocument)
  ) {
    return
  }
  inspectorRemovalCleanupDocs.add(ownerDocument)
  ownerDocument.addEventListener('hb-i3d-component-removed', (event: any) => {
    const detail = event?.detail || {}
    const componentId = detail.componentId
    if (componentId === undefined || componentId === null) return
    const projectId = typeof detail.projectId === 'string' ? detail.projectId : ''
    unbindInspectorComponent(componentId)
    sceneStateByKey.delete(`${projectId}/${componentId}`)
    lastOpenInspectorGroupByComponent.delete(String(componentId))
    if (typeof componentId !== 'string') lastOpenInspectorGroupByComponent.delete(componentId)
    if (inspectorJumpState.lastComponentId === String(componentId)) {
      inspectorJumpState.lastComponentId = ''
      inspectorJumpState.query = ''
      inspectorJumpState.focused = false
    }
  })
}

/** 户型载入状态（按 projectId/componentId 记忆）：重开检查器保留上次载入结果。值类型宽松，与拆分前行为一致。 */
export const sceneStateByKey = new Map<string, any>()

export async function requestInteraction3dScene() {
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
