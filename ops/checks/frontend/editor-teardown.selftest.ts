/**
 * `runEditorTeardown` 的契约自检（bun 直接执行 TS）。
 *
 * 这段回收原本内联在 `bootEditor()` 的返回闭包里，6000 行里的一小段 —— 抽成模块后
 * 才有可能验证它。钉住四条：
 *
 * 1. 顺序：先注销命令通道，再释放托管的 `resources`，最后销毁渲染器 / 断开画布观察器；
 * 2. 单条失败不阻断其余回收（渲染器可能已随上下文丢失而不可用）；
 * 3. 幂等：`resources.dispose()` 可重复调用，渲染器引用置空后不再重复销毁；
 * 4. `documentElement` 上的定尺类名与 CSS 变量被摘除（无 DOM 时可省略）。
 *
 * 运行：`bun ops/checks/frontend/editor-teardown.selftest.ts`
 */
import { createEditorResources } from '../../../homeos/frontend/src/studio/platform/editor-resources'
import {
  EDITOR_DOCUMENT_ELEMENT_CLASSES,
  EDITOR_DOCUMENT_ELEMENT_PROPERTIES,
  runEditorTeardown,
  type EditorTeardownHandles,
} from '../../../homeos/frontend/src/studio/dashboard-editor/boot/teardown'

const failures: string[] = []
const check = (name: string, ok: boolean, detail = '') => {
  if (!ok) failures.push(`${name}${detail ? `：${detail}` : ''}`)
}

function makeHandles(
  behavior: { rendererDestroy?: () => void; documentElement?: EditorTeardownHandles['documentElement'] } = {},
) {
  const calls: string[] = []
  let renderer: { destroy?: () => void } | null = {
    destroy() {
      calls.push('renderer')
      behavior.rendererDestroy?.()
    },
  }
  const resources = createEditorResources('selftest')
  // 两个「轮询」登记进托管实例：dispose 时必须被逐个释放。
  resources.track(() => calls.push('poll1'), 'timers')
  resources.track(() => calls.push('poll2'), 'timers')
  resources.observe({
    disconnect() {
      calls.push('bodyObserver')
    },
  })

  const removedClasses: string[] = []
  const removedProperties: string[] = []
  const handles: EditorTeardownHandles = {
    registerEditorCommandHandler: () => calls.push('commandHandler'),
    resources,
    get renderer() {
      return renderer
    },
    clearRenderer: () => {
      calls.push('clearRenderer')
      renderer = null
    },
    workspaceResizeObserver: {
      disconnect() {
        calls.push('workspaceResizeObserver')
      },
    },
    documentElement:
      behavior.documentElement === undefined
        ? {
            classList: { remove: (name) => removedClasses.push(name) },
            style: { removeProperty: (name) => removedProperties.push(name) },
          }
        : behavior.documentElement,
  }
  return { handles, calls, resources, removedClasses, removedProperties, getRenderer: () => renderer }
}

// ── 1 + 3. 顺序与幂等 ────────────────────────────────────────────────
{
  const { handles, calls, resources, removedClasses, removedProperties, getRenderer } = makeHandles()
  runEditorTeardown(handles)

  check('先注销命令通道', calls[0] === 'commandHandler', calls.join(','))
  check('轮询全部取消', calls.includes('poll1') && calls.includes('poll2'))
  check(
    '渲染器在画布观察器之前销毁',
    calls.indexOf('renderer') < calls.indexOf('workspaceResizeObserver'),
    calls.join(','),
  )
  check('body 观察器被断开', calls.includes('bodyObserver'))
  check(
    'resources 已清空',
    Object.values(resources.counts()).every((n) => n === 0),
    JSON.stringify(resources.counts()),
  )
  check('渲染器引用被置空', getRenderer() === null)
  check(
    '定尺类名被摘除',
    EDITOR_DOCUMENT_ELEMENT_CLASSES.every((c) => removedClasses.includes(c)),
  )
  check(
    '定尺变量被摘除',
    EDITOR_DOCUMENT_ELEMENT_PROPERTIES.every((p) => removedProperties.includes(p)),
  )

  // 重复调用：句柄已置空，不应重复销毁也不应抛错
  runEditorTeardown(handles)
  check('重复调用不重复销毁渲染器', calls.filter((c) => c === 'renderer').length === 1)
}

// ── 2. 单条失败不阻断其余回收 ────────────────────────────────────────
{
  const { handles, calls } = makeHandles({
    rendererDestroy: () => {
      throw new Error('renderer boom')
    },
  })
  runEditorTeardown(handles)
  check('渲染器销毁失败后仍然置空', calls.includes('clearRenderer'))
  check('渲染器销毁失败后仍断开画布观察器', calls.includes('workspaceResizeObserver'))
}

// ── 4. 无 DOM 环境可省略 documentElement ─────────────────────────────
{
  const { handles } = makeHandles({ documentElement: null })
  runEditorTeardown(handles)
  check('可省略 documentElement', true)
}

if (failures.length) {
  console.error(`runEditorTeardown 自检失败 ${failures.length} 项：`)
  for (const item of failures) console.error(`  ✗ ${item}`)
  process.exit(1)
}
console.log('runEditorTeardown 自检通过：顺序 / 失败不阻断 / 幂等 / 定尺清理 四类契约成立。')
