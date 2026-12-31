
<script setup lang="ts">
/** Vue 壳层（顶栏 / 分栏折叠 / 缩放）+ 既有 DOM 契约供 bootEditor 操作。 */
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { isDynamicImportFailure, reloadOnceForStaleChunk, STALE_CHUNK_HINT } from '@/core/base/lazy-component'
import { onBeforeRouteLeave, useRouter } from 'vue-router'
import { createBootController } from '@/studio/platform/boot-controller'
import { useChromeStore } from '../../core/state/chrome-store'
import pkg from '../../../package.json'
import { versionedAssetUrl } from '@/studio/shared/util/asset-revision'
const logoSrc = versionedAssetUrl('/static/images/icons/homeos-mark-white-orange.svg')
import { useStudioEditorStore } from '@/studio/state/editor.store.ts'
import { StudioTopBar, StudioZoomBar } from '@/studio/chrome/index'
import { useMobileDrawers } from '@/studio/chrome/use-mobile-drawers'
import EditorAlignBar from '@/studio/chrome/EditorAlignBar.vue'
import '@/studio/chrome/styles/chrome.css'
import '@/studio/chrome/styles/native-dialogs.css'
import '@/studio/chrome/styles/canvas-welcome.css'
import '@/studio/shared/styles/theme.css'
import { Undo2, Redo2, Shapes } from '@lucide/vue'
import { SETTINGS_ROUTES } from '@/core/registry/settings-route'
import MediaInspectors from '@/studio/chrome/editor/MediaInspectors.vue'
import ChartInspectors from '@/studio/chrome/editor/ChartInspectors.vue'
import DeviceInspectors from '@/studio/chrome/editor/DeviceInspectors.vue'
import ButtonInspectors from '@/studio/chrome/editor/ButtonInspectors.vue'
import LayoutInspectors from '@/studio/chrome/editor/LayoutInspectors.vue'
import EditorDialogs from '@/studio/chrome/editor/EditorDialogs.vue'
import Overlays from '@/studio/chrome/editor/Overlays.vue'
import { disposeEditorCanvasWelcome } from '../layout-editor/canvas/welcome'

const router = useRouter()
const editorStore = useStudioEditorStore()
const chrome = useChromeStore()

/** 离开仪表盘编辑器前拦住未保存的修改。 */
onBeforeRouteLeave(async () => {
  if (!editorStore.dirty) return true
  return await chrome.confirm(
    '仪表盘还有未保存的修改。选择「继续编辑」可返回保存；选择「放弃修改并离开」将丢失本次修改。',
    '离开仪表盘编辑器？',
    { confirmText: '放弃修改并离开', cancelText: '继续编辑', type: 'danger' },
  )
})

const { isNarrow, leftOpen: mobileLeftOpen, rightOpen: mobileRightOpen, setLeftOpen, setRightOpen } = useMobileDrawers()

/** 窄屏抽屉默认收起且与桌面折叠偏好隔离；桌面继续沿用持久化的折叠状态。 */
const leftPanelClosed = computed(() => (isNarrow.value ? !mobileLeftOpen.value : editorStore.leftCollapsed))
const rightPanelClosed = computed(() => (isNarrow.value ? !mobileRightOpen.value : editorStore.rightCollapsed))

const rootClass = computed(() => [
  'editor-chrome-root',
  !isNarrow.value && editorStore.leftCollapsed ? 'sc-shell--left-collapsed' : '',
  !isNarrow.value && editorStore.rightCollapsed ? 'sc-shell--right-collapsed' : '',
  isNarrow.value && mobileLeftOpen.value ? 'sc-shell--mobile-left-open' : '',
  isNarrow.value && mobileRightOpen.value ? 'sc-shell--mobile-right-open' : '',
])

const rootStyle = computed(() => ({
  // 折叠时内联变量必须归零，否则会盖过 .sc-shell--left-collapsed 的 --sc-left
  '--sc-left': editorStore.leftCollapsed ? '0px' : `${editorStore.leftWidth}px`,
  '--sc-right': editorStore.rightCollapsed ? '0px' : `${editorStore.rightWidth}px`,
  '--sc-canvas-zoom': String(editorStore.canvasZoom),
}))

function toggleLeft() {
  if (isNarrow.value) setLeftOpen(!mobileLeftOpen.value)
  else editorStore.toggleLeft()
}

function toggleRight() {
  if (isNarrow.value) setRightOpen(!mobileRightOpen.value)
  else editorStore.toggleRight()
}

function goBack() {
  // 设置页深链是 /settings?tab=layout，不是 /settings/display（后者会命中 pathMatch 兜底）
  router.push(SETTINGS_ROUTES.layout()).catch(() => {
    router.push('/settings').catch(() => undefined)
  })
}

function openFloorplan() {
  editorStore.command({ type: 'openFloorplan' })
}

let facadeBound = false
let disposed = false
const bootError = ref('')

/** canvasZoom 落在 document / 两个容器 class 上：引导失败与卸载时必须收回，重试时再恢复。 */
function clearCanvasZoomArtifacts(): void {
  document.documentElement.style.removeProperty('--sc-canvas-zoom')
  document.getElementById('editor-canvas')?.classList.remove('sc-canvas-zoom')
  document.getElementById('dashboard-preview')?.classList.remove('sc-canvas-zoom')
}

function applyCanvasZoomArtifacts(): void {
  document.documentElement.style.setProperty('--sc-canvas-zoom', String(editorStore.canvasZoom))
  document.getElementById('editor-canvas')?.classList.add('sc-canvas-zoom')
  document.getElementById('dashboard-preview')?.classList.add('sc-canvas-zoom')
}

/** teardownEditor 是异步的（先 flush 未保存改动再释放），Vue 的 onBeforeUnmount 不会等待。
 * 控制器把多次挂载/卸载串成共享串行链，下一次 mount 先等链尾，避免旧实例 finally 里的 resetEditorFacade 清掉新实例的 facade。 */
const bootController = createBootController({
  name: 'editor-view',
  canRun: () => !disposed,
  boot: async (ctx) => {
    if (!ctx.isCurrent()) return
    if (!facadeBound) {
      editorStore.bindFacade()
      facadeBound = true
    }
    applyCanvasZoomArtifacts()
    // hls.min.js 不再在编辑器引导阶段阻塞加载：相机预览创建播放器前由@/shared/camera/hls-loader 按需加载，无摄像头页面完全不下发该脚本。
    await import('@/studio/logging/global-log')
    if (!ctx.isCurrent()) return
    // 编辑器的坞脚没有商店入口（那里只有一个购买提示文案），因此不再在引导路径上打一次 /public/config：登录/注册/激活三页各自用 useStoreLinks 拿地址。
    const editor = await import('@/studio/layout-editor/boot/index')
    if (!ctx.isCurrent()) return
    editor.bootEditor()
    ctx.registerTeardown(editor.teardownEditor)
    editorStore.command({ type: 'setLeftCollapsed', collapsed: editorStore.leftCollapsed })
    editorStore.command({ type: 'setRightCollapsed', collapsed: editorStore.rightCollapsed })
    editorStore.command({ type: 'setZoom', zoom: editorStore.canvasZoom })
  },
  onError: (error) => {
    if (isDynamicImportFailure(error) && reloadOnceForStaleChunk(error)) return
    window.HomeOSLog?.error?.(error, { phase: 'editor-view-boot' })
    if (facadeBound) {
      facadeBound = false
      editorStore.unbindFacade()
    }
    clearCanvasZoomArtifacts()
    disposeEditorCanvasWelcome()
    bootError.value = isDynamicImportFailure(error) ? STALE_CHUNK_HINT : '编辑器加载失败，请检查网络后重试。'
  },
})

async function bootEditorView(): Promise<void> {
  if (disposed) return
  bootError.value = ''
  await bootController.mount()
}

function retryBoot(): void {
  if (disposed) return
  void bootEditorView()
}

onMounted(() => {
  void bootEditorView()
})

onBeforeUnmount(() => {
  disposed = true
  if (facadeBound) {
    facadeBound = false
    editorStore.unbindFacade()
  }
  // canvasZoom 是全局 document 级副作用（CSS 变量 + 两个容器的 class），卸载时必须收回，否则离开编辑器后仪表盘预览仍带着编辑器的缩放比例与 class。
  clearCanvasZoomArtifacts()
  // 欢迎叠层的动画帧与轮询都在模块闭包里，离开编辑器必须主动收：否则路由切换后它仍会每帧 draw 一块已经被 Vue 拆掉的 canvas。
  disposeEditorCanvasWelcome()
  // onBeforeUnmount 是同步的：异步回收交给控制器共享串行链，失败只记日志；下一次挂载前会等它。
  void bootController.unmount()
})

watch(
  () => editorStore.canvasZoom,
  () => {
    applyCanvasZoomArtifacts()
  },
  { immediate: true },
)
</script>

<template>
  <div :class="rootClass" :style="rootStyle">
    <StudioTopBar
      :title="editorStore.projectName"
      eyebrow="HOMEOS · DASHBOARD EDITOR"
      back-label="返回后台"
      :dirty="editorStore.dirty"
      :save-state="editorStore.saveState"
      show-left-toggle
      show-right-toggle
      :left-collapsed="leftPanelClosed"
      :right-collapsed="rightPanelClosed"
      @back="goBack"
      @toggle-left="toggleLeft"
      @toggle-right="toggleRight"
    >
      <template #center>
        <StudioZoomBar
          :zoom="editorStore.canvasZoom"
          @update:zoom="editorStore.setZoom($event)"
          @fit="editorStore.command({ type: 'fitZoom' })"
        />
        <EditorAlignBar />
      </template>
      <template #actions>
        <button
          type="button"
          class="sc-btn sc-btn--icon"
          title="撤销"
          :disabled="!editorStore.canUndo"
          @click="editorStore.command({ type: 'undo' })"
        >
          <Undo2 class="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          class="sc-btn sc-btn--icon"
          title="重做"
          :disabled="!editorStore.canRedo"
          @click="editorStore.command({ type: 'redo' })"
        >
          <Redo2 class="w-3.5 h-3.5" />
        </button>
        <button type="button" class="sc-btn" @click="openFloorplan">
          <Shapes class="w-3.5 h-3.5" />
          户型图绘制
        </button>
        <button id="global-log-open" class="sc-btn global-log-open" type="button" title="全局日志">
          <i aria-hidden="true"></i>
          日志
        </button>
        <button
          type="button"
          class="sc-btn sc-btn--primary"
          :disabled="!editorStore.dirty || editorStore.saveState === 'saving'"
          @click="editorStore.command({ type: 'save' })"
        >
          保存
        </button>
      </template>
    </StudioTopBar>

    <!-- 隐藏的 DOM 契约：引擎查询 .editor-header / #save，视觉由 Vue 顶栏接管 -->
    <header class="editor-header sc-legacy-hidden" aria-hidden="true">
        <div class="brand-lockup"><img class="brand-icon"
                :src="logoSrc" alt=""><strong>HomeOS</strong><span
                class="version">{{ pkg.version }}</span></div>
        <button id="save" class="primary editor-save" type="button" disabled>保存</button>
    </header>
    <main class="editor-shell">
        <aside
          class="panel navigator"
          :class="{ 'is-collapsed': leftPanelClosed }"
          :aria-hidden="leftPanelClosed"
        >
            <div class="panel-heading navigator-heading">
                <h2>控件图层</h2> <button id="project-floorplan-open" class="project-floorplan-open"
                    type="button">户型图绘制</button>
            </div>
            <div id="navigator-content">
                <div class="dashboard-control">
                    <div class="dashboard-behavior">
                        <button type="button" id="day-night-open" hidden>日夜自动切换</button>
                        <button type="button" id="screensaver-open" hidden>屏保设置</button>
                    </div>
                    <section id="dashboard-font-settings" class="dashboard-font-settings"
                        aria-labelledby="dashboard-font-settings-title" hidden>
                        <div class="dashboard-font-settings-heading"><strong
                                id="dashboard-font-settings-title">当前仪表盘全局字体</strong><button type="button"
                                data-manage-fonts>管理字体</button></div>
                        <div class="dashboard-font-settings-fields">
                            <label>中文<select id="dashboard-chinese-font" data-font-role="chinese"
                                    aria-label="仪表盘中文字体">
                                    <option value="device">跟随设备</option>
                                </select></label>
                            <label>英文 / 数字<select id="dashboard-latin-font" data-font-role="latin"
                                    aria-label="仪表盘英文与数字字体">
                                    <option value="device">跟随设备</option>
                                </select></label>
                        </div>
                    </section>
                    <div class="dashboard-control-heading"><span>仪表盘</span><button id="project-new"
                            type="button">新建</button></div>
                    <div class="page-select-row dashboard-select-row"> <select id="project-select" aria-label="选择仪表盘"
                            disabled>
                            <option value="">暂无仪表盘</option>
                        </select> <button id="project-actions-button" type="button" aria-label="仪表盘操作"
                            aria-expanded="false" disabled>···</button>
                        <div id="project-actions-menu" class="page-actions-menu" hidden> <button type="button"
                                data-project-action="edit">重命名</button> <button type="button"
                                data-project-action="resize">修改分辨率</button> <button type="button"
                                data-project-action="duplicate">复制</button> <button type="button" class="danger"
                                data-project-action="delete">删除</button> </div>
                    </div>
                </div>
                <div class="editor-content-tabs" role="tablist" aria-label="编辑内容"> <button id="show-page-editor"
                        class="active" type="button" role="tab" aria-selected="true">页面</button> <button
                        id="show-popup-editor" type="button" role="tab" aria-selected="false">组合弹窗</button> </div>
                <div class="page-control">
                    <div class="dashboard-control-heading"><span>选择页面</span><button id="page-new" type="button"
                            disabled>新建</button></div>
                    <div class="page-select-row"> <select id="page-select" aria-label="页面" disabled>
                            <option value="">暂无页面</option>
                        </select> <button id="page-actions-button" type="button" aria-label="页面操作" aria-expanded="false"
                            disabled>···</button>
                        <div id="page-actions-menu" class="page-actions-menu" hidden> <button id="default-page-action"
                                type="button" data-page-action="default">设为默认首屏</button> <button type="button"
                                data-page-action="rename">重命名</button> <button type="button"
                                data-page-action="duplicate">复制</button> <button type="button" class="danger"
                                data-page-action="delete">删除</button> </div>
                    </div>
                </div>
                <div class="popup-control" hidden>
                    <div class="dashboard-control-heading"><span>全局组合弹窗</span>
                        <div class="popup-heading-actions">
                            <button id="popup-new" type="button" disabled>新建</button>
                            <button id="popup-actions-button" type="button" aria-label="组合弹窗操作"
                                aria-expanded="false" disabled>···</button>
                        </div>
                    </div>
                    <select id="popup-select" aria-label="选择组合弹窗" hidden disabled data-native-select="true">
                        <option value="">暂无组合弹窗</option>
                    </select>
                    <div id="popup-list" class="popup-list" role="listbox" aria-label="已创建的组合弹窗"></div>
                    <div id="popup-actions-menu" class="page-actions-menu popup-list-context-menu" hidden> <button
                            type="button" data-popup-action="rename">重命名</button> <button type="button"
                            data-popup-action="duplicate">复制</button> <button type="button" class="danger"
                            data-popup-action="delete">删除</button> </div>
                </div>
                <div class="element-list-tabs" role="tablist" aria-label="控件分类"> <button id="show-shared-components"
                        class="active" type="button" role="tab" aria-selected="true">侧边栏</button> <button id="show-page-components"
                        type="button" role="tab" aria-selected="false">主页面</button> </div> <button id="add-component-button"
                    class="add-element-button" type="button" title="从模板库添加控件" disabled>＋ 添加控件</button>
                <div id="shared-component-list" class="element-list"></div>
                <div id="page-component-list" class="element-list" hidden></div>
            </div>
        </aside>
        <section class="workspace-panel">
            <div class="workspace-heading">
                <div class="workspace-heading-copy">
                    <h2 id="workspace-title">页面画布</h2><span id="workspace-resolution" class="workspace-resolution"
                        hidden></span>
                    <p id="dashboard-display-hint" class="dashboard-display-hint" hidden>展示地址 <a
                            id="dashboard-display-link" target="_blank" rel="noopener noreferrer"></a></p>
                </div>
                <div class="workspace-toolbar">
                    <div class="workspace-primary-actions">
                        <div id="day-night-preview" role="group" aria-label="预览时段" hidden>
                            <button type="button" data-phase="day">☀ 白天</button>
                            <button type="button" data-phase="night">🌙 晚上</button>
                        </div>
                        <div class="history-toolbar-actions" aria-label="编辑历史"><button id="undo"
                                class="history-toolbar-button" type="button" title="撤销（最多 10 步）" aria-label="撤销"
                                disabled><svg viewBox="0 0 24 24" aria-hidden="true">
                                    <path d="M10 5 4 10l6 5" />
                                    <path d="M4 10h10a5 5 0 0 1 0 10H9" />
                                </svg></button><button id="redo" class="history-toolbar-button" type="button"
                                title="重做（最多 10 步）" aria-label="重做" disabled><svg viewBox="0 0 24 24"
                                    aria-hidden="true">
                                    <path d="m14 5 6 5-6 5" />
                                    <path d="M20 10H10a5 5 0 0 0 0 10h5" />
                                </svg></button></div>
                        <div class="workspace-modes" role="tablist" aria-label="中间区域显示内容"><button
                                id="show-editor-preview" class="active" type="button" role="tab"
                                aria-selected="true">编辑</button><button id="show-dashboard-preview" type="button"
                                role="tab" aria-selected="false">仪表盘</button></div>
                    </div>
                </div>
            </div>
            <div class="workspace empty">
                <div id="editor-canvas" class="workspace-empty-state">
                    <div class="canvas-message"><strong>请从左侧新建仪表盘。</strong></div>
                </div>
                <div id="dashboard-preview" class="workspace-mode-surface dashboard-preview canvas-placeholder" hidden>
                    <div class="canvas-message"><strong>请从左侧新建仪表盘。</strong></div>
                </div>
                <div id="custom-popup-editor" class="workspace-mode-surface custom-popup-editor" hidden></div>
                <!-- 手写欢迎叠层：铺满工作区，`background: inherit` 继承网格底纹。 -->
                <div id="editor-canvas-welcome" class="editor-canvas-welcome" role="status" aria-hidden="true">
                    <div class="editor-canvas-welcome-art" aria-hidden="true">
                        <canvas width="796" height="136"></canvas>
                        <span>Welcome to HomeOS</span>
                    </div>
                    <span class="editor-canvas-welcome-caption">加载中…</span>
                </div>
                <!-- 情景弹窗编辑器不在这里开宿主：直接把编辑器挂到 `<main class="editor-shell">`（上游 `host: document.querySelector("main")`），绝对定位铺满整个编辑器区域，连左右侧栏一起盖住。放在工作区里会只剩画布宽度，三栏（180 + 预览 + 300）挤爆。 -->
            </div>
        </section>
        <aside
          class="panel inspector"
          :class="{ 'is-collapsed': rightPanelClosed }"
          :aria-hidden="rightPanelClosed"
        >
            <div class="panel-heading">
                <h2>属性</h2>
            </div>
            <div id="day-night-summary" hidden><span></span><button type="button">修改</button></div>
            <div id="day-night-lock-row" hidden>
                <button id="day-night-lock" type="button" class="day-night-toggle" role="checkbox" aria-checked="false">
                    不随日夜自动变色<small id="day-night-mixed" hidden>部分固定</small><span aria-hidden="true"></span>
                </button>
            </div>
            <div id="inspector-empty" class="property-section inspector-empty">
                <p>选择一个控件开始编辑。</p>
            </div>
            <MediaInspectors />
            <LayoutInspectors />
            <ButtonInspectors />
            <ChartInspectors />
            <DeviceInspectors />
        </aside>
    </main>
    <EditorDialogs />
    <Overlays />
    <div
      v-if="bootError"
      class="editor-boot-error editor-boot-error__overlay"
      role="alert"
    >
      <div class="editor-boot-error__card">
        <p style="margin: 0 0 16px;">{{ bootError }}</p>
        <button type="button" class="sc-btn sc-btn--primary" @click="retryBoot">重试</button>
      </div>
    </div>
  </div>
</template>
