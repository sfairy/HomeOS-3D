/** 检查器编辑绑定 / 场景状态生命周期自检：组件移除、项目切换、整体 dispose 都不得遗留订阅或本地状态。 */
import {
  bindNavigationEditEvents,
  bindPopupEditEvents,
  disposeInspectorState,
  inspectorJumpState,
  installInspectorRemovalCleanup,
  lastOpenInspectorGroupByComponent,
  pruneInspectorStateForProject,
  sceneStateByKey,
  unbindInspectorComponent,
} from '../../../../homeos/frontend/src/studio/bridge/editor-inspector-state'

const failures: string[] = []
let checkCount = 0
function check(name: string, condition: boolean, detail = '') {
  checkCount += 1
  if (!condition) failures.push(`${name}${detail ? `：${detail}` : ''}`)
}

type SyntheticEvent = { type: string; detail: unknown }

function createEditorView() {
  let unsubscribeCount = 0
  let handler: ((event: unknown) => void) | null = null
  return {
    view: {
      subscribeEdit(callback: (event: unknown) => void) {
        handler = callback
        return () => {
          unsubscribeCount += 1
        }
      },
    },
    get unsubscribeCount() {
      return unsubscribeCount
    },
    emit(event: unknown) {
      handler?.(event)
    },
  }
}

function createOwnerDocument() {
  const listeners = new Map<string, Set<(event: SyntheticEvent) => void>>()
  return {
    addEventListener(type: string, listener: (event: SyntheticEvent) => void) {
      let bucket = listeners.get(type)
      if (!bucket) {
        bucket = new Set()
        listeners.set(type, bucket)
      }
      bucket.add(listener)
    },
    removeEventListener(type: string, listener: (event: SyntheticEvent) => void) {
      listeners.get(type)?.delete(listener)
    },
    dispatch(type: string, detail: Record<string, unknown>) {
      for (const listener of [...(listeners.get(type) || [])]) listener({ type, detail })
    },
    listenerCount(type: string) {
      return listeners.get(type)?.size ?? 0
    },
  }
}

// ── 1. 组件移除事件：解绑一次、清对应状态、监听安装幂等 ──
{
  disposeInspectorState()
  const navigationView = createEditorView()
  const popupView = createEditorView()
  let navigationEvents = 0
  let popupEvents = 0
  bindNavigationEditEvents('c1', navigationView.view, () => (navigationEvents += 1), 'p1')
  bindPopupEditEvents('c1', popupView.view, () => (popupEvents += 1), 'p1')
  navigationView.emit({ type: 'navigation' })
  popupView.emit({ type: 'popup' })
  check('移除前编辑事件正常派发', navigationEvents === 1 && popupEvents === 1)

  sceneStateByKey.set('p1/c1', { state: 'ready' })
  sceneStateByKey.set('p2/c2', { state: 'ready' })
  lastOpenInspectorGroupByComponent.set('c1', 'devices')
  inspectorJumpState.lastComponentId = 'c1'
  inspectorJumpState.query = '扫地机'
  inspectorJumpState.focused = true

  const ownerDocument = createOwnerDocument()
  installInspectorRemovalCleanup(ownerDocument)
  installInspectorRemovalCleanup(ownerDocument)
  check('移除监听只安装一次', ownerDocument.listenerCount('hb-i3d-component-removed') === 1)

  ownerDocument.dispatch('hb-i3d-component-removed', { componentId: 'c1', projectId: 'p1' })
  check('移除后导航订阅恰好解绑一次', navigationView.unsubscribeCount === 1)
  check('移除后弹窗订阅恰好解绑一次', popupView.unsubscribeCount === 1)
  check('移除只清当前项目场景状态', !sceneStateByKey.has('p1/c1') && sceneStateByKey.has('p2/c2'))
  check('移除清掉上次展开分组', !lastOpenInspectorGroupByComponent.has('c1'))
  check(
    '移除重置当前搜索状态',
    inspectorJumpState.lastComponentId === '' && inspectorJumpState.query === '' && !inspectorJumpState.focused,
  )

  ownerDocument.dispatch('hb-i3d-component-removed', { componentId: 'c1', projectId: 'p1' })
  navigationView.emit({ type: 'navigation' })
  popupView.emit({ type: 'popup' })
  check('重复移除幂等且不再派发旧处理器', navigationEvents === 1 && popupEvents === 1)
  check('重复移除不重复解绑', navigationView.unsubscribeCount === 1 && popupView.unsubscribeCount === 1)
}

// ── 2. 项目切换：旧项目绑定与场景状态被清理，当前项目保留且可重复清理 ──
{
  disposeInspectorState()
  const oldNavigationView = createEditorView()
  const oldPopupView = createEditorView()
  const currentNavigationView = createEditorView()
  const currentPopupView = createEditorView()
  bindNavigationEditEvents('old-c', oldNavigationView.view, () => {}, 'p1')
  bindPopupEditEvents('old-c', oldPopupView.view, () => {}, 'p1')
  bindNavigationEditEvents('new-c', currentNavigationView.view, () => {}, 'p2')
  bindPopupEditEvents('new-c', currentPopupView.view, () => {}, 'p2')
  sceneStateByKey.set('p1/old-c', { state: 'old' })
  sceneStateByKey.set('p2/new-c', { state: 'new' })
  lastOpenInspectorGroupByComponent.set('new-c', 'appearance')

  pruneInspectorStateForProject('p2')
  check('项目切换解绑旧项目导航订阅', oldNavigationView.unsubscribeCount === 1)
  check('项目切换解绑旧项目弹窗订阅', oldPopupView.unsubscribeCount === 1)
  check(
    '项目切换保留当前项目绑定',
    currentNavigationView.unsubscribeCount === 0 && currentPopupView.unsubscribeCount === 0,
  )
  check('项目切换删除旧项目场景状态', !sceneStateByKey.has('p1/old-c') && sceneStateByKey.has('p2/new-c'))
  check('项目切换保留上次展开分组', lastOpenInspectorGroupByComponent.get('new-c') === 'appearance')

  pruneInspectorStateForProject('p2')
  check(
    '重复项目清理幂等',
    oldNavigationView.unsubscribeCount === 1 &&
      oldPopupView.unsubscribeCount === 1 &&
      currentNavigationView.unsubscribeCount === 0 &&
      currentPopupView.unsubscribeCount === 0 &&
      sceneStateByKey.has('p2/new-c'),
  )
}

// ── 3. 单控件解绑：只解绑该控件、幂等、不影响其他控件 ──
{
  disposeInspectorState()
  const firstNavigation = createEditorView()
  const firstPopup = createEditorView()
  const secondNavigation = createEditorView()
  bindNavigationEditEvents('c1', firstNavigation.view, () => {}, 'p1')
  bindPopupEditEvents('c1', firstPopup.view, () => {}, 'p1')
  bindNavigationEditEvents('c2', secondNavigation.view, () => {}, 'p1')
  sceneStateByKey.set('p1/c1', { state: 'ready' })

  unbindInspectorComponent('c1')
  unbindInspectorComponent('c1')
  check('单控件解绑导航与弹窗各一次', firstNavigation.unsubscribeCount === 1 && firstPopup.unsubscribeCount === 1)
  check('单控件解绑不影响其他控件', secondNavigation.unsubscribeCount === 0)
  check('单控件解绑保留场景状态（由移除事件或 dispose 清理）', sceneStateByKey.has('p1/c1'))
}

// ── 4. 整体 dispose：所有绑定、场景状态、展开记录与搜索状态清空且幂等 ──
{
  disposeInspectorState()
  const navigationView = createEditorView()
  const popupView = createEditorView()
  bindNavigationEditEvents('c1', navigationView.view, () => {}, 'p1')
  bindPopupEditEvents('c1', popupView.view, () => {}, 'p1')
  sceneStateByKey.set('p1/c1', { state: 'ready' })
  sceneStateByKey.set('/legacy', { state: 'ready' })
  lastOpenInspectorGroupByComponent.set('c1', 'weather')
  inspectorJumpState.lastComponentId = 'c1'
  inspectorJumpState.query = '雨'
  inspectorJumpState.focused = true

  disposeInspectorState()
  check('dispose 解绑全部导航与弹窗订阅', navigationView.unsubscribeCount === 1 && popupView.unsubscribeCount === 1)
  check('dispose 清空场景状态', sceneStateByKey.size === 0)
  check('dispose 清空上次展开分组', lastOpenInspectorGroupByComponent.size === 0)
  check(
    'dispose 重置搜索状态',
    inspectorJumpState.lastComponentId === '' && inspectorJumpState.query === '' && !inspectorJumpState.focused,
  )

  disposeInspectorState()
  check(
    '重复 dispose 幂等',
    navigationView.unsubscribeCount === 1 && popupView.unsubscribeCount === 1 && sceneStateByKey.size === 0,
  )
}

// ── 5. 取消订阅抛错不阻断其余清理 ──
{
  disposeInspectorState()
  const throwingView = {
    subscribeEdit() {
      return () => {
        throw new Error('unsubscribe boom')
      }
    },
  }
  bindNavigationEditEvents('c1', throwingView, () => {}, 'p1')
  bindPopupEditEvents('c2', throwingView, () => {}, 'p1')
  sceneStateByKey.set('p1/c1', { state: 'ready' })
  let threw = false
  try {
    disposeInspectorState()
  } catch {
    threw = true
  }
  check('取消订阅抛错被隔离', !threw)
  check('取消订阅抛错后状态仍被清空', sceneStateByKey.size === 0)
  let pruneThrew = false
  try {
    disposeInspectorState()
    pruneInspectorStateForProject('')
  } catch {
    pruneThrew = true
  }
  check('清理路径重复执行不抛错', !pruneThrew)
}

if (failures.length) {
  console.error(`检查器生命周期自检失败 ${failures.length} 项（共 ${checkCount} 项）：`)
  for (const item of failures) console.error(`  ✗ ${item}`)
  process.exit(1)
}
console.log(`检查器生命周期自检通过：${checkCount} 项（组件移除 / 项目切换 / 幂等 / 异常隔离）`)
