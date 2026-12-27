/** studio 子系统的唯一公开面：根（非 studio）代码只允许 `import ... from '@/studio/index'`，由 `ops/checks/frontend/static-guards.mjs` 的 studio-deps 守卫强制（白名单只减不增）。 */

// 页面资源（构建期注入 index.html 的样式/脚本清单）
export * from './page-assets'

// facade 引擎（根 store ↔ studio 三类 facade 的命令/状态通道）
export * from './engine/index'

// shell 导航（根 router 把跳转能力注册给 studio）
export * from './platform/shell-navigation'

// 外壳 chrome 桥（3D runtime 独立构建没有 Pinia，由根入口注册主应用 store 通道）
export { registerShellChromeBridge, type ShellChromeBridge } from './platform/shell-chrome'

// 自定义元素 `hb-choice` 注册：改成路由按需加载，避免根入口静态拉入整套富下拉实现；
// 根代码仍只通过 `@/studio` 引用，不产生深引。
let choiceControlReady: Promise<void> | null = null
export function ensureChoiceControlRegistered(): Promise<void> {
  if (!choiceControlReady) {
    choiceControlReady = import('./shared/picker/choice-control').then(({ defineChoiceControl }) => {
      defineChoiceControl()
    })
  }
  return choiceControlReady
}

// 路由入口：入口视图留在 studio 内（`entries/`），只暴露懒加载器给根 router，保持按路由分包。
// studio 系视图（含 display / 编辑器）可能渲染 `<hb-choice>`，在视图 chunk 就绪前先注册自定义元素。
const withChoiceControl = async (loader: () => Promise<any>) => {
  await ensureChoiceControlRegistered()
  return loader()
}
export const loadStudioView = () => withChoiceControl(() => import('./entries/StudioView.vue'))
export const loadEditorView = () => withChoiceControl(() => import('./entries/EditorView.vue'))
export const loadDisplayView = () => withChoiceControl(() => import('./entries/DisplayView.vue'))
