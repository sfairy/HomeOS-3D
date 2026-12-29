
<script setup lang="ts">
/** Vue 壳层（顶栏 / 工作流 / 平面聚焦 / 撤销）+ DOM 契约供 bootStudio 操作。 */
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { onBeforeRouteLeave, useRoute, useRouter } from 'vue-router'
import { createBootController } from '@/studio/platform/boot-controller'
import { useStudioFloorplanStore } from '@/studio/state/floorplan.store.ts'
import { useChromeStore } from '../../core/state/chrome-store'
import { versionedAssetUrl } from '@/studio/shared/util/asset-revision'
const logoSrc = versionedAssetUrl('/static/images/icons/homeos-mark-white-orange.svg')
import { StudioTopBar } from '@/studio/chrome/index'
import { useMobileDrawers } from '@/studio/chrome/use-mobile-drawers'
import '@/studio/chrome/styles/chrome.css'
import '@/studio/chrome/styles/native-dialogs.css'
import '@/studio/shared/styles/theme.css'
import { Undo2, Redo2, Focus, PanelsTopLeft } from '@lucide/vue'
import { studioStartupFail, studioStartupPhase } from '@/core/ui/studio-startup'
import { applyStudioPanelRatios } from '@/studio/shared/panel-ratios'
// bootStudio 在 onMounted 同步读 #plan-canvas / 对话框等节点：这些壳必须同步挂载，不能 defineAsyncComponent。
import PlanPanel from '@/studio/chrome/creator/PlanPanel.vue'
import PlacedPanel from '@/studio/chrome/creator/PlacedPanel.vue'
import StudioDialogs from '@/studio/chrome/creator/StudioDialogs.vue'
import Overlays from '@/studio/chrome/creator/Overlays.vue'
import { WORKFLOW_STEPS } from './creator-async'
import { shellNotify } from '@/studio/platform/shell-chrome'
import { LEAVE_PLAN_FOCUS_EVENT } from '@/studio/shared/studio-events'
// 平面分区工具被 authoring 交互模块静态引用，按需动态 import 只会让构建器生成空壳 chunk。
import {
  beginFloorRegionSplit,
  cancelFloorRegionSplit as cancelFloorRegionSplitAction,
  floorRegionDrawState,
  setFloorRegionSegmentMode,
} from '@/studio/authoring/interaction/floor-region-tools'

const route = useRoute()
const router = useRouter()
const floorplanStore = useStudioFloorplanStore()
const chrome = useChromeStore()

/** 首帧排布用的两个宿主：右栏宽度（`.studio-shell` 的 `--details-panel-width`）与右栏内预览高度（`.details-panel` 的 `--preview-panel-height`）。首帧先按上次落地的比例排布，否则从仪表盘编辑器切进来时会先按 CSS 兜底画一帧、再跳到用户实际调过的宽度 —— 那就是切换过程中那一下「样式不对」。 */
const studioShellEl = ref<HTMLElement | null>(null)
const detailsPanelEl = ref<HTMLElement | null>(null)

/** 舞台 iframe / 自动导图嵌入态：不挂创作顶栏，避免步骤条叠进 3D 画布 */
const showCreatorChrome = computed(
  () => route.meta.bodyClass !== 'interaction3d-stage' && route.query['auto-diagram-embed'] !== '1',
)

const { isNarrow, leftOpen: mobileLeftOpen, rightOpen: mobileRightOpen, setLeftOpen, setRightOpen } = useMobileDrawers()

/** 窄屏左右栏按抽屉显示，默认闭合且一次只开一侧；桌面沿用持久化折叠偏好。嵌入舞台（3D 交互 / 自动导图）必须始终展开预览，不能被抽屉默认折叠。 */
const libraryPanelClosed = computed(() =>
  !showCreatorChrome.value ? false : isNarrow.value ? !mobileLeftOpen.value : floorplanStore.libraryCollapsed,
)
const rightPanelClosed = computed(() =>
  !showCreatorChrome.value ? false : isNarrow.value ? !mobileRightOpen.value : floorplanStore.planFocus,
)

const rootClass = computed(() => [
  'studio-chrome-root',
  !showCreatorChrome.value ? 'sc-embed-stage' : '',
  showCreatorChrome.value && !isNarrow.value && floorplanStore.libraryCollapsed ? 'sc-shell--library-rail' : '',
  showCreatorChrome.value && !isNarrow.value && floorplanStore.planFocus ? 'sc-shell--plan-focus' : '',
  showCreatorChrome.value && isNarrow.value && mobileLeftOpen.value ? 'sc-shell--mobile-left-open' : '',
  showCreatorChrome.value && isNarrow.value && mobileRightOpen.value ? 'sc-shell--mobile-right-open' : '',
])

function toggleLibraryPanel() {
  if (isNarrow.value) setLeftOpen(!mobileLeftOpen.value)
  else floorplanStore.toggleLibrary()
}

function toggleRightPanel() {
  if (isNarrow.value) setRightOpen(!mobileRightOpen.value)
  else floorplanStore.togglePlanFocus()
}

let embeddedResizeFrame = 0
let facadeBound = false
let disposed = false

/** 卸载顺序：上一次 studio 的异步 teardown（flush 未保存改动 + 释放渲染器）可能与下一次进入并发。
 * 控制器统一串行链与 epoch，下一次 mount 先等链尾，避免旧实例的 resetStudioFacade 清掉新实例 facade。 */
const bootController = createBootController({
  name: 'studio-view',
  canRun: () => !disposed,
  boot: async (ctx) => {
    // 界面顶栏已经挂上，但 3D 那半边还没影子：遮罩文案从这里开始接管，直到 boot 自己走完四段并把遮罩撤掉。
    studioStartupPhase('正在准备户型模型…')
    if (!ctx.isCurrent()) return
    floorplanStore.bindFacade()
    facadeBound = true
    const [stageStartupModule, studio] = await Promise.all([
      import('@/studio/authoring/app/stage-startup'),
      import('@/studio/authoring/app/lifecycle'),
    ])
    if (!ctx.isCurrent()) return
    // 只在进入舞台/户型页后触发场景预读与舞台模块 import，普通路由不再在模块求值期发请求。
    stageStartupModule.ensureStageStartup()
    studio.bootStudio()
    ctx.registerTeardown(studio.teardownStudio)
  },
  onError: (error) => {
    studioStartupFail(error instanceof Error ? error.message : undefined)
  },
})

onBeforeRouteLeave(async () => {
  // SPA 内返回不会触发 beforeunload；dirty 时先让用户确认，避免 teardown 的异步 flush 失败后只留一条日志、编辑静默丢失。
  if (!floorplanStore.dirty) return true
  return await chrome.confirm(
    '户型还有未保存的修改。选择「继续编辑」可返回保存；选择「放弃修改并离开」将丢失本次修改。',
    '离开户型绘制？',
    { confirmText: '放弃修改并离开', cancelText: '继续编辑', type: 'danger' },
  )
})

function goBack() {
  router.push('/studio/editor').catch(() => {
    router.push('/settings').catch(() => undefined)
  })
}

function jumpStep(step: string) {
  // 第 6 步不是「跳到导出面板」，而是先让用户选出路（2D 导图 / 3D 交互）。上游把这一步做成 `apply-floorplan-dialog`；这里保持同一语义，弹窗由本文件绑定。
  if (step === 'export') {
    openApplyFloorplanDialog()
    return
  }
  floorplanStore.command({ type: 'setWorkflowStep', step })
}

/** 打开「应用户型」弹窗。 */
function openApplyFloorplanDialog() {
  const dialog = document.getElementById('apply-floorplan-dialog') as HTMLDialogElement | null
  if (!dialog) return
  if (typeof dialog.showModal === 'function') dialog.showModal()
  else dialog.open = true
}

function bindApplyFloorplanDialog() {
  const dialog = document.getElementById('apply-floorplan-dialog') as HTMLDialogElement | null
  if (!dialog || dialog.dataset.applyFloorplanBound === '1') return
  dialog.dataset.applyFloorplanBound = '1'
  dialog.querySelector('#apply-floorplan-export')?.addEventListener('click', () => {
    dialog.close()
    document.getElementById('open-export')?.click()
  })
  dialog.querySelector('#apply-floorplan-interaction')?.addEventListener('click', () => {
    dialog.close()
    router.push('/studio/editor').catch(() => undefined)
  })
}

/** 地面分区检查器：按 facade 选区显隐。标记必须常驻（boot 按固定 id 绑定元素），所以这里只切 `hidden` 与文案，不创建/销毁节点 —— 否则 boot 再渲染时拿不到元素。 */
function syncFloorRegionInspector(selection: { label: string; regionCount: number; canSplit: boolean } | null) {
  const section = document.getElementById('floor-region-inspector')
  if (!section) return
  section.hidden = !selection
  if (!selection) return
  const title = document.getElementById('floor-region-title')
  if (title) title.textContent = selection.label
  const hint = section.querySelector<HTMLElement>('[data-floor-region-instruction]')
  if (hint) {
    const drawing = floorRegionDrawState()
    hint.textContent = drawing.drawing
      ? drawing.hint
      : '点「画分割线」后可连续选点，直线/弧线混合切分或圈出区域。Backspace 撤回，Enter 闭合，A 切换直线/弧线。'
  }
  const actions = section.querySelector<HTMLElement>('[data-floor-region-actions]')
  if (actions) actions.hidden = !selection.canSplit
}

/** 「画分割线」：只把工具状态切到切分模式，真正的两个点由画布点击收集。 */
function startFloorRegionSplit() {
  const drawing = floorRegionDrawState()
  if (drawing.drawing) {
    cancelFloorRegionSplitAction()
    return
  }
  if (!beginFloorRegionSplit()) {
    shellNotify('请先在平面上点选一块地面（地面分区工具）。', 'warning')
  }
}
function setFloorSegment(mode: 'line' | 'arc') {
  setFloorRegionSegmentMode(mode)
}
/** 「取消画线」：放弃当前分割线的第一个点，回到选铺面状态。与 Esc 等价，但必须有一个可点的按钮：触屏设备没有 Esc。 */
function cancelFloorRegionSplit() {
  cancelFloorRegionSplitAction()
}

/** 「平面聚焦」把右栏压成 0 宽（见 chrome.css），而「3D为主」要把 3D 面板搬进那一列：引擎在切换前发这个事件，这里退出聚焦，避免 3D 画布量成 0×0、连切换条都一起隐身。必须走 store（根类由 `floorplanStore.planFocus` 算出），只改 class 会被下一次渲染覆盖回去。 */
function leavePlanFocusForWorkspace() {
  floorplanStore.leavePlanFocus()
}

// 地面分区选区变化 → 检查器显隐（facade 是唯一来源；这里不缓存副本，避免两处状态打架）。
watch(
  () => floorplanStore.floorRegion,
  (next) => syncFloorRegionInspector(next),
  { flush: 'post' },
)

onMounted(async () => {
  // 第一帧就按上次的面板比例排布（同步执行，早于浏览器绘制与下面的 await）：否则场景 settings 到达前壳层按 CSS 兜底排，随后再跳到真实宽度。
  applyStudioPanelRatios(studioShellEl.value, detailsPanelEl.value)
  // 引擎侧的工作区切换会发这个事件：先挂监听，别等 boot 完成才收得到。
  window.addEventListener(LEAVE_PLAN_FOCUS_EVENT, leavePlanFocusForWorkspace)
  // 上一次 studio 的异步回收必须先结束：它会 resetStudioFacade 并释放全局监听，与新实例的 bindFacade/bootStudio 交错时会把新实例的 facade 清掉。
  const booted = await bootController.mount()
  if (!booted || disposed) return
  floorplanStore.command({
    type: 'setLibraryCollapsed',
    collapsed: floorplanStore.libraryCollapsed,
  })
  floorplanStore.command({ type: 'setPlanFocus', focus: floorplanStore.planFocus })
  syncFloorRegionInspector(floorplanStore.floorRegion)
  bindApplyFloorplanDialog()
  // 嵌入舞台：壳层裁成全屏后再催一次 resize，避免首帧按错误视口框相机
  if (!showCreatorChrome.value) {
    embeddedResizeFrame = requestAnimationFrame(() => {
      embeddedResizeFrame = 0
      window.dispatchEvent(new Event('resize'))
    })
  }
})

onBeforeUnmount(() => {
  disposed = true
  window.removeEventListener(LEAVE_PLAN_FOCUS_EVENT, leavePlanFocusForWorkspace)
  if (embeddedResizeFrame) cancelAnimationFrame(embeddedResizeFrame)
  embeddedResizeFrame = 0
  if (facadeBound) {
    facadeBound = false
    floorplanStore.unbindFacade()
  }
  // onBeforeUnmount 是同步的：异步回收交给控制器共享串行链，失败只记日志；下一次挂载前会等它。
  void bootController.unmount()
})
</script>

<template>
  <div :class="rootClass">
    <StudioTopBar
      v-if="showCreatorChrome"
      title="户型图绘制"
      eyebrow="HOMEOS · 3D STUDIO"
      back-label="返回编辑器"
      :dirty="floorplanStore.dirty"
      :save-state="floorplanStore.saveState"
      show-left-toggle
      show-right-toggle
      :left-collapsed="libraryPanelClosed"
      :right-collapsed="rightPanelClosed"
      @back="goBack"
      @toggle-left="toggleLibraryPanel"
      @toggle-right="toggleRightPanel"
    >
      <template #center>
        <ol class="sc-workflow" aria-label="制作步骤">
          <li v-for="(step, index) in WORKFLOW_STEPS" :key="step.id">
            <button
              type="button"
              class="sc-workflow__step"
              :class="{
                'is-active': floorplanStore.workflowStep === step.id,
              }"
              :data-step="step.id"
              :aria-current="floorplanStore.workflowStep === step.id ? 'step' : undefined"
              @click="jumpStep(step.id)"
            >
              <i>{{ index + 1 }}</i>{{ step.label }}
            </button>
          </li>
        </ol>
      </template>
      <template #actions>
        <button
          type="button"
          class="sc-btn sc-btn--icon"
          title="撤销"
          aria-label="撤销"
          :disabled="!floorplanStore.canUndo"
          @click="floorplanStore.command({ type: 'undo' })"
        >
          <Undo2 class="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          class="sc-btn sc-btn--icon"
          title="重做"
          aria-label="重做"
          :disabled="!floorplanStore.canRedo"
          @click="floorplanStore.command({ type: 'redo' })"
        >
          <Redo2 class="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          class="sc-btn"
          :class="{ 'sc-btn--active': isNarrow ? mobileRightOpen : floorplanStore.planFocus }"
          :aria-pressed="isNarrow ? mobileRightOpen : floorplanStore.planFocus"
          title="平面聚焦"
          @click="toggleRightPanel"
        >
          <Focus class="w-3.5 h-3.5" />
          平面聚焦
        </button>
        <button
          type="button"
          class="sc-btn"
          :class="{ 'sc-btn--active': isNarrow ? mobileLeftOpen : !floorplanStore.libraryCollapsed }"
          :aria-pressed="isNarrow ? mobileLeftOpen : !floorplanStore.libraryCollapsed"
          title="资源库"
          @click="toggleLibraryPanel"
        >
          <PanelsTopLeft class="w-3.5 h-3.5" />
          资源库
        </button>
      </template>
    </StudioTopBar>

    <!-- 小屏可用性提示：编辑器以桌面三栏 + 画布为主，窄屏不隐藏功能，但先说明限制，避免用户在手机上反复尝试拖拽后才判断「是不是坏了」。仅创作壳显示，嵌入舞台不显示。 -->
    <p v-if="showCreatorChrome" class="studio-mobile-hint" role="note">
      户型绘制为桌面优先：小屏可查看与微调，复杂编辑建议在 1024px 以上的屏幕完成。
    </p>

    <!-- 保留旧 header 供引擎查询 id（project-name / save-state / studio-back-link / workflow） -->
    <header class="studio-header sc-legacy-hidden" aria-hidden="true">
        <div class="header-leading"> <img class="brand-logo"
                :src="logoSrc" alt="HomeOS">
            <div class="header-title">
                <p>HOMEOS · DESKTOP CREATOR</p>
                <div class="header-title-row">
                    <h1 id="project-name">户型图绘制</h1> <a id="studio-back-link" class="back-link" href="/"
                        aria-label="返回编辑器">← <span>返回编辑器</span></a>
                </div>
            </div>
        </div>
        <div class="workflow-center">
            <ol class="workflow-steps" aria-label="制作步骤">
                <li data-step="background"><i>1</i>导入底图</li>
                <li data-step="scale"><i>2</i>标定比例</li>
                <li data-step="walls"><i>3</i>绘制空间</li>
                <li data-step="items"><i>4</i>摆放物件</li>
                <li data-step="lights"><i>5</i>放置灯光</li>
                <li data-step="export" title="2D 导出图片，3D 用于交互组件"><i>6</i>应用户型</li>
            </ol>
        </div>
        <div class="header-actions"> <span id="save-state" class="save-state"><i></i>正在载入…</span> </div>
    </header>
    <main ref="studioShellEl" class="studio-shell" data-editor-workspace="true">
        <aside
          class="library-panel panel-surface"
          :class="{ 'is-collapsed': libraryPanelClosed }"
          :aria-hidden="libraryPanelClosed"
        >
            <section class="start-card">
                <div class="start-card-row">
                    <h2>户型底图</h2>
                    <div class="background-actions"><button id="import-plan" class="primary-action"
                            type="button">导入</button><button id="toggle-background" type="button"
                            disabled>隐藏</button><button id="remove-plan" type="button"
                            disabled>移除</button></div>
                </div> <input aria-hidden="true" tabindex="-1" id="plan-file" type="file"
                    accept=".png,.jpg,.jpeg,.webp,.svg,.bmp,.gif,image/png,image/jpeg,image/webp,image/svg+xml,image/bmp,image/gif"
                    hidden>
                <div id="background-import-error" class="background-import-error" hidden>
                    <p id="background-import-message" role="alert"></p> <button id="background-import-copy"
                        type="button">复制诊断信息</button>
                    <details>
                        <summary>查看详情</summary><textarea id="background-import-details" aria-label="底图导入诊断信息"
                            readonly rows="10"></textarea>
                    </details>
                </div>
            </section>
            <section class="floor-manager-card">
                <div class="start-card-row">
                    <h2>楼层</h2>
                    <div class="floor-heading-actions"><button id="align-floor" type="button" hidden
                            disabled>对齐楼层</button><button id="add-floor" type="button">新增楼层</button></div>
                </div>
                <div id="floor-list" class="floor-list" aria-label="楼层列表"></div>
            </section>
            <section class="model-settings-card">
                <div class="model-settings-row">
                    <h2>墙体</h2><label title="墙高（m）"><span>高</span><input id="global-wall-height" aria-label="墙高（米）"
                            type="number" min="0.01" max="6" step="0.01" value="2.4"></label><label
                        title="墙厚（m）"><span>厚</span><input id="global-wall-thickness" aria-label="墙厚（米）" type="number"
                            min="0.01" max="3" step="0.01" value="0.15"></label>
                </div>
                <div class="model-settings-option-row"><label title="通用墙体透明度"><span>透明度</span><input
                            id="global-wall-opacity" aria-label="通用墙体透明度（百分比）" type="number" min="0" max="100" step="1"
                            value="25"></label><span class="floor-edge-label">橙边</span><button id="toggle-floor-edge"
                        type="button" aria-pressed="true">显示</button></div>
            </section>
            <div class="library-mode-tabs" role="group" aria-label="物品面板">
                <button type="button" data-library-mode="assets" class="active"
                    aria-pressed="true">素材库</button>
                <button type="button" data-library-mode="placed" aria-pressed="false">已放置</button>
            </div>
            <PlacedPanel />
            <section class="asset-library-card">
                <div class="section-heading">
                    <div><span class="eyebrow">OBJECTS</span>
                        <h2>模型库</h2>
                    </div><input id="asset-search" class="asset-search" type="search" placeholder="搜索模型"
                        aria-label="搜索当前分类模型" autocomplete="off" spellcheck="false">
                </div>
                <div class="asset-category-tabs" role="group" aria-label="模型分类"><button class="active" type="button"
                        data-asset-category="home" aria-pressed="true">家居</button><button type="button"
                        data-asset-category="appliance" aria-pressed="false">电器</button><button type="button"
                        data-asset-category="courtyard" aria-pressed="false">庭院</button><button type="button"
                        data-asset-category="light" aria-pressed="false">灯光</button><button type="button"
                        data-asset-category="decoration" aria-pressed="false">自定义</button></div>
                <!-- 自定义：上传静态 GLB 后可拖入户型，也能在 3D 仪表盘与导图里显示。整段常驻（hidden 控制显隐），因为 boot 按固定 id 绑定元素。 -->
                <section id="decoration-library" aria-label="自定义模型" hidden>
                    <div class="decoration-actions">
                        <button type="button" class="primary-action" data-decoration-upload>上传 GLB</button>
                        <button type="button" data-decoration-help aria-haspopup="dialog"
                            aria-controls="decoration-upload-dialog">上传说明</button>
                    </div>
                    <input type="file" accept=".glb,model/gltf-binary" aria-label="选择 GLB 文件" hidden>
                    <p class="decoration-status" role="status" aria-live="polite"></p>
                    <div class="asset-grid" data-decoration-list></div>
                    <div class="light-group-context-menu" data-decoration-menu role="menu" aria-label="装饰模型操作"
                        hidden><button type="button" data-delete-decoration role="menuitem">删除模型</button></div>
                </section>
                <p id="asset-search-empty" class="asset-search-empty" role="status" hidden>当前分类没有匹配的模型</p>
                <div id="light-asset-row" class="light-asset-row" aria-label="灯具模板" hidden><button
                        class="asset-card light-asset-card" type="button" draggable="true" data-item-type="downlight"
                        aria-label="筒射灯" title="筒射灯"><span class="light-asset-icon light-asset-icon-downlight"
                            aria-hidden="true"></span></button><button class="asset-card light-asset-card" type="button"
                        draggable="true" data-item-type="ceilinglight" aria-label="吸顶灯" title="吸顶灯"><span
                            class="light-asset-icon light-asset-icon-ceiling" aria-hidden="true"></span></button><button
                        class="asset-card light-asset-card" type="button" draggable="true" data-item-type="striplight"
                        aria-label="灯带" title="灯带"><span class="light-asset-icon light-asset-icon-strip"
                            aria-hidden="true"></span></button></div>
                <section id="light-layer-panel" class="light-layer-panel" hidden>
                    <div class="light-layer-heading">
                        <div><button id="light-groups-off" type="button">全关</button><button id="add-light-group"
                                type="button" title="新建灯组">新建灯组</button></div>
                    </div>
                    <div id="light-group-list" class="light-group-list"></div>
                </section>
                <div id="asset-grid" class="asset-grid" aria-label="模型库">
                    <div class="asset-group-heading" data-asset-heading-category="home" data-library-group="living">客厅家具</div>
                    <button class="asset-card" type="button" draggable="true" data-item-type="sofa"
                        data-library-category="home" data-library-group="living" data-library-name="沙发"
                        data-asset-subcategory="living"><i>▰</i><span>沙发</span><small>2.20 × 0.90m</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="sofa-single"
                        data-library-category="home" data-library-group="living" data-library-name="单人沙发"
                        data-asset-subcategory="living"><i>▰</i><span>单人沙发</span><small>1.05 × 0.90m</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="sofa-l"
                        data-library-category="home" data-library-group="living" data-library-name="L 型沙发"
                        data-asset-subcategory="living"><i>▰</i><span>L 型沙发</span><small>2.80 × 1.60m</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="coffeetable"
                        data-library-category="home" data-library-group="living" data-library-name="组合茶几"
                        data-asset-subcategory="living"><i>◉</i><span>组合茶几</span><small>1.90 × 1.05m</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="squarecoffeetable"
                        data-library-category="home" data-library-group="living" data-library-name="方茶几"
                        data-asset-subcategory="living"><i>▦</i><span>方茶几</span><small>1.40 × 0.70m</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="tea-table-set"
                        data-library-category="home" data-library-group="living" data-library-name="组合茶桌"
                        data-asset-subcategory="living"><i>▦</i><span>组合茶桌</span><small>1.61 × 1.40m · 含圈椅</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="tvstand"
                        data-library-category="home" data-library-group="living" data-library-name="电视柜"
                        data-asset-subcategory="living"><i>▬</i><span>电视柜</span><small>1.80 × 0.42m</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="side-table"
                        data-library-category="home" data-library-group="living" data-library-name="边几"
                        data-asset-subcategory="living"><i>▤</i><span>边几</span><small>独立模型</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="rocking-chair"
                        data-library-category="home" data-library-group="living" data-library-name="摇椅"
                        data-asset-subcategory="living"><i>▤</i><span>摇椅</span><small>0.62 × 1.15m</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="bicycle-rack"
                        data-library-category="home" data-library-group="living" data-library-name="自行车＋停放架"
                        data-asset-subcategory="living"><i>▤</i><span>自行车＋停放架</span><small>0.64 × 1.77m</small></button>
                    <div class="asset-group-heading" data-asset-heading-category="home" data-library-group="storage">柜架收纳</div>
                    <button class="asset-card" type="button" draggable="true" data-item-type="wardrobe"
                        data-library-category="home" data-library-group="storage" data-library-name="衣柜"
                        data-asset-subcategory="bedroom"><i>▤</i><span>衣柜</span><small>1.80 × 0.64m</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="drawer-chest"
                        data-library-category="home" data-library-group="storage" data-library-name="斗柜"
                        data-asset-subcategory="bedroom"><i>▤</i><span>斗柜</span><small>1.05 × 0.45m</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="sideboard"
                        data-library-category="home" data-library-group="storage" data-library-name="餐边柜"
                        data-asset-subcategory="dining"><i>▤</i><span>餐边柜</span><small>1.60 × 0.45m</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="cabinet"
                        data-library-category="home" data-library-group="storage" data-library-name="储物柜"
                        data-asset-subcategory="dining"><i>▥</i><span>储物柜</span><small>1.60 × 0.45m</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="glasscabinet"
                        data-library-category="home" data-library-group="storage" data-library-name="玻璃柜"
                        data-asset-subcategory="dining"><i>▧</i><span>玻璃柜</span><small>1.20 × 0.40m</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="shelf"
                        data-library-category="home" data-library-group="storage" data-library-name="货架"
                        data-asset-subcategory="dining"><i>▤</i><span>货架</span><small>1.20 × 0.45m</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="wallcabinet"
                        data-library-category="home" data-library-group="storage" data-library-name="吊柜"
                        data-asset-subcategory="dining"><i>▧</i><span>吊柜</span><small>1.50 × 0.35m</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="storage-cart"
                        data-library-category="home" data-library-group="storage" data-library-name="三层收纳推车"
                        data-asset-subcategory="dining"><i>▤</i><span>三层收纳推车</span><small>独立模型</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="storage-box"
                        data-library-category="home" data-library-group="storage" data-library-name="收纳箱"
                        data-asset-subcategory="dining"><i>▤</i><span>收纳箱</span><small>独立模型</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="single-glass-cabinet"
                        data-library-category="home" data-library-group="storage" data-library-name="单列玻璃展示柜"
                        data-asset-subcategory="storage"><i>▤</i><span>单列玻璃展示柜</span><small>独立模型</small></button>
                    <div class="asset-group-heading" data-asset-heading-category="home" data-library-group="entry">玄关用品</div>
                    <button class="asset-card" type="button" draggable="true" data-item-type="full-length-mirror"
                        data-library-category="home" data-library-group="entry" data-library-name="穿衣镜"
                        data-asset-subcategory="decor"><i>▤</i><span>穿衣镜</span><small>0.52 × 0.35m</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="shoecabinet"
                        data-library-category="home" data-library-group="entry" data-library-name="鞋柜"
                        data-asset-subcategory="dining"><i>▥</i><span>鞋柜</span><small>1.80 × 0.42m</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="coat-rack"
                        data-library-category="home" data-library-group="entry" data-library-name="衣帽架"
                        data-asset-subcategory="dining"><i>▤</i><span>衣帽架</span><small>0.45 × 0.43m</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="shoe-bench"
                        data-library-category="home" data-library-group="entry" data-library-name="换鞋凳"
                        data-asset-subcategory="entry"><i>▤</i><span>换鞋凳</span><small>独立模型</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="umbrella-stand"
                        data-library-category="home" data-library-group="entry" data-library-name="雨伞架"
                        data-asset-subcategory="entry"><i>▤</i><span>雨伞架</span><small>独立模型</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="wall-coat-hooks"
                        data-library-category="home" data-library-group="entry" data-library-name="壁挂衣钩"
                        data-asset-subcategory="entry"><i>▤</i><span>壁挂衣钩</span><small>独立模型</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="folding-screen"
                        data-library-category="home" data-library-group="entry" data-library-name="屏风"
                        data-asset-subcategory="entry"><i>▤</i><span>屏风</span><small>独立模型</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="suitcase"
                        data-library-category="home" data-library-group="entry" data-library-name="行李箱"
                        data-asset-subcategory="entry"><i>▤</i><span>行李箱</span><small>独立模型</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="slim-recessed-cabinet"
                        data-library-category="home" data-library-group="entry" data-library-name="窄高置物柜"
                        data-asset-subcategory="dining"><i>▤</i><span>窄高置物柜</span><small>独立模型</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="entryway-niche-cabinet"
                        data-library-category="home" data-library-group="entry" data-library-name="玄关到顶柜"
                        data-asset-subcategory="entry"><i>▤</i><span>玄关到顶柜</span><small>1.30 × 0.68m</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="arched-glass-console"
                        data-library-category="home" data-library-group="entry" data-library-name="拱形玻璃玄关台"
                        data-asset-subcategory="entry"><i>▤</i><span>拱形玻璃玄关台</span><small>0.78 × 0.60m</small></button>
                    <div class="asset-group-heading" data-asset-heading-category="home" data-library-group="bedroom">卧室家具</div>
                    <button class="asset-card" type="button" draggable="true" data-item-type="bed"
                        data-library-category="home" data-library-group="bedroom" data-library-name="双人床"
                        data-asset-subcategory="bedroom"><i>▤</i><span>双人床</span><small>1.92 × 2.18m</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="loft-bed-circle"
                        data-library-category="home" data-library-group="bedroom" data-library-name="圆孔高架床"
                        data-asset-subcategory="bedroom"><i>▤</i><span>圆孔高架床</span><small>2.40 × 1.83m</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="double-open-wardrobe"
                        data-library-category="home" data-library-group="bedroom" data-library-name="双列开放衣柜"
                        data-asset-subcategory="bedroom"><i>▤</i><span>双列开放衣柜</span><small>1.18 × 0.59m</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="bunk-bed"
                        data-library-category="home" data-library-group="bedroom" data-library-name="上下铺"
                        data-asset-subcategory="bedroom"><i>▤</i><span>上下铺</span><small>1.18 × 2.06m</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="nightstand"
                        data-library-category="home" data-library-group="bedroom" data-library-name="床头柜"
                        data-asset-subcategory="bedroom"><i>▣</i><span>床头柜</span><small>0.50 × 0.42m</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="curtain"
                        data-library-category="home" data-library-group="bedroom" data-library-name="窗帘"
                        data-asset-subcategory="bedroom"><i>▥</i><span>窗帘</span><small>1.80 × 0.18m</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="vanity"
                        data-library-category="home" data-library-group="bedroom" data-library-name="梳妆台"
                        data-asset-subcategory="bedroom"><i>◫</i><span>梳妆台</span><small>1.20 × 0.50m</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="round-double-bed"
                        data-library-category="home" data-library-group="bedroom" data-library-name="圆形双人床"
                        data-asset-subcategory="bedroom"><i>▤</i><span>圆形双人床</span><small>独立模型</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="bed-end-bench"
                        data-library-category="home" data-library-group="bedroom" data-library-name="床尾凳"
                        data-asset-subcategory="bedroom"><i>▤</i><span>床尾凳</span><small>独立模型</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="tatami"
                        data-library-category="home" data-library-group="bedroom" data-library-name="榻榻米"
                        data-asset-subcategory="bedroom"><i>▤</i><span>榻榻米</span><small>2.00 × 2.10m</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="bed-storage-chest"
                        data-library-category="home" data-library-group="bedroom" data-library-name="床尾储物箱"
                        data-asset-subcategory="bedroom"><i>▤</i><span>床尾储物箱</span><small>独立模型</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="bed-tray"
                        data-library-category="home" data-library-group="bedroom" data-library-name="床上托盘"
                        data-asset-subcategory="bedroom"><i>▤</i><span>床上托盘</span><small>独立模型</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="jewelry-box"
                        data-library-category="home" data-library-group="bedroom" data-library-name="首饰收纳盒"
                        data-asset-subcategory="bedroom"><i>▤</i><span>首饰收纳盒</span><small>独立模型</small></button>
                    <div class="asset-group-heading" data-asset-heading-category="home" data-library-group="kitchen-furniture">厨房家具</div>
                    <button class="asset-card" type="button" draggable="true" data-item-type="table"
                        data-library-category="home" data-library-group="kitchen-furniture" data-library-name="餐桌组合"
                        data-asset-subcategory="dining"><i>▦</i><span>餐桌组合</span><small>2.40 × 1.80m</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="rounddiningtable"
                        data-library-category="home" data-library-group="kitchen-furniture" data-library-name="圆形餐桌"
                        data-asset-subcategory="dining"><i>◉</i><span>圆形餐桌</span><small>2.20 × 2.20m</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="chair"
                        data-library-category="home" data-library-group="kitchen-furniture" data-library-name="椅子"
                        data-asset-subcategory="dining"><i>◇</i><span>椅子</span><small>0.50 × 0.50m</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="bar"
                        data-library-category="home" data-library-group="kitchen-furniture" data-library-name="吧台"
                        data-asset-subcategory="dining"><i>▰</i><span>吧台</span><small>2.20 × 0.65m</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="bar-stool"
                        data-library-category="home" data-library-group="kitchen-furniture" data-library-name="吧台椅"
                        data-asset-subcategory="dining"><i>▤</i><span>吧台椅</span><small>独立模型</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="kitchen-island"
                        data-library-category="home" data-library-group="kitchen-furniture" data-library-name="岛台"
                        data-asset-subcategory="dining"><i>▤</i><span>岛台</span><small>独立模型</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="kitchenbase"
                        data-library-category="home" data-library-group="kitchen-furniture" data-library-name="厨房地柜"
                        data-asset-subcategory="kitchen-bath"><i>▤</i><span>厨房地柜</span><small>2.40 × 0.60m</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="kitchensink"
                        data-library-category="home" data-library-group="kitchen-furniture" data-library-name="地柜带水盆"
                        data-asset-subcategory="kitchen-bath"><i>▣</i><span>地柜带水盆</span><small>1.20 × 0.60m</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="kitchencooktop"
                        data-library-category="home" data-library-group="kitchen-furniture" data-library-name="地柜带燃气灶"
                        data-asset-subcategory="kitchen-bath"><i>▦</i><span>地柜带燃气灶</span><small>1.20 × 0.60m</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="kitchenisland"
                        data-library-category="home" data-library-group="kitchen-furniture" data-library-name="岛台（旧版）"
                        data-asset-subcategory="kitchen-furniture"><i>▭</i><span>岛台（旧版）</span><small>2.40 × 0.80m</small></button>
                    <div class="asset-group-heading" data-asset-heading-category="home" data-library-group="kitchen-tools">厨房用品</div>
                    <button class="asset-card" type="button" draggable="true" data-item-type="dish-rack"
                        data-library-category="home" data-library-group="kitchen-tools" data-library-name="碗碟沥水架"
                        data-asset-subcategory="kitchen-tools"><i>▤</i><span>碗碟沥水架</span><small>独立模型</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="knife-block"
                        data-library-category="home" data-library-group="kitchen-tools" data-library-name="刀具架"
                        data-asset-subcategory="kitchen-tools"><i>▤</i><span>刀具架</span><small>独立模型</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="cutting-board-rack"
                        data-library-category="home" data-library-group="kitchen-tools" data-library-name="砧板架"
                        data-asset-subcategory="kitchen-tools"><i>▤</i><span>砧板架</span><small>独立模型</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="spice-set"
                        data-library-category="home" data-library-group="kitchen-tools" data-library-name="调味瓶组合"
                        data-asset-subcategory="kitchen-tools"><i>▤</i><span>调味瓶组合</span><small>独立模型</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="cookware-set"
                        data-library-category="home" data-library-group="kitchen-tools" data-library-name="锅具组合"
                        data-asset-subcategory="kitchen-tools"><i>▤</i><span>锅具组合</span><small>独立模型</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="mug-tree"
                        data-library-category="home" data-library-group="kitchen-tools" data-library-name="杯架"
                        data-asset-subcategory="kitchen-tools"><i>▤</i><span>杯架</span><small>独立模型</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="capsule-rack"
                        data-library-category="home" data-library-group="kitchen-tools" data-library-name="咖啡胶囊架"
                        data-asset-subcategory="kitchen-tools"><i>▤</i><span>咖啡胶囊架</span><small>独立模型</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="rice-bin"
                        data-library-category="home" data-library-group="kitchen-tools" data-library-name="米桶"
                        data-asset-subcategory="kitchen-tools"><i>▤</i><span>米桶</span><small>独立模型</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="fruit-basket"
                        data-library-category="home" data-library-group="kitchen-tools" data-library-name="水果篮"
                        data-asset-subcategory="kitchen-tools"><i>▤</i><span>水果篮</span><small>独立模型</small></button>
                    <div class="asset-group-heading" data-asset-heading-category="home" data-library-group="bathroom">卫浴用品</div>
                    <button class="asset-card" type="button" draggable="true" data-item-type="basin"
                        data-library-category="home" data-library-group="bathroom" data-library-name="台盆"
                        data-asset-subcategory="kitchen-bath"><i>◉</i><span>台盆</span><small>0.90 × 0.50m</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="countertop"
                        data-library-category="home" data-library-group="bathroom" data-library-name="台面"
                        data-asset-subcategory="kitchen-bath"><i>▭</i><span>台面</span><small>0.90 × 0.50m</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="toilet"
                        data-library-category="home" data-library-group="bathroom" data-library-name="马桶"
                        data-asset-subcategory="kitchen-bath"><i>◒</i><span>马桶</span><small>0.42 × 0.70m</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="squattoilet"
                        data-library-category="home" data-library-group="bathroom" data-library-name="蹲便"
                        data-asset-subcategory="kitchen-bath"><i>▱</i><span>蹲便</span><small>0.45 × 0.65m</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="urinal"
                        data-library-category="home" data-library-group="bathroom" data-library-name="小便斗"
                        data-asset-subcategory="kitchen-bath"><i>◖</i><span>小便斗</span><small>0.38 × 0.34m</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="shower"
                        data-library-category="home" data-library-group="bathroom" data-library-name="花洒"
                        data-asset-subcategory="kitchen-bath"><i>♨</i><span>花洒</span><small>0.90 × 0.90m</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="bathtub"
                        data-library-category="home" data-library-group="bathroom" data-library-name="浴缸"
                        data-asset-subcategory="kitchen-bath"><i>▱</i><span>浴缸</span><small>1.70 × 0.78m</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="glasspartition"
                        data-library-category="home" data-library-group="bathroom" data-library-name="玻璃隔断"
                        data-asset-subcategory="kitchen-bath"><i>▥</i><span>玻璃隔断</span><small>1.20 × 0.08m</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="heated-towel-rail"
                        data-library-category="home" data-library-group="bathroom" data-library-name="电热毛巾架"
                        data-asset-subcategory="bathroom"><i>▤</i><span>电热毛巾架</span><small>独立模型</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="shower-stool"
                        data-library-category="home" data-library-group="bathroom" data-library-name="淋浴凳"
                        data-asset-subcategory="bathroom"><i>▤</i><span>淋浴凳</span><small>独立模型</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="toiletry-set"
                        data-library-category="home" data-library-group="bathroom" data-library-name="洗漱用品组合"
                        data-asset-subcategory="bathroom"><i>▤</i><span>洗漱用品组合</span><small>独立模型</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="hairdryer-holder"
                        data-library-category="home" data-library-group="bathroom" data-library-name="吹风机支架"
                        data-asset-subcategory="bathroom"><i>▤</i><span>吹风机支架</span><small>独立模型</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="toothbrush-holder"
                        data-library-category="home" data-library-group="bathroom" data-library-name="壁挂牙刷架"
                        data-asset-subcategory="bathroom"><i>▤</i><span>壁挂牙刷架</span><small>独立模型</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="mop-sink"
                        data-library-category="home" data-library-group="bathroom" data-library-name="拖把池"
                        data-asset-subcategory="bathroom"><i>▤</i><span>拖把池</span><small>独立模型</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="foot-spa"
                        data-library-category="home" data-library-group="bathroom" data-library-name="足浴盆"
                        data-asset-subcategory="bathroom"><i>▤</i><span>足浴盆</span><small>独立模型</small></button>
                    <div class="asset-group-heading" data-asset-heading-category="home" data-library-group="office">书房家具</div>
                    <button class="asset-card" type="button" draggable="true" data-item-type="desk"
                        data-library-category="home" data-library-group="office" data-library-name="桌子"
                        data-asset-subcategory="bedroom"><i>▱</i><span>桌子</span><small>1.40 × 0.65m</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="office-chair"
                        data-library-category="home" data-library-group="office" data-library-name="办公椅"
                        data-asset-subcategory="bedroom"><i>▤</i><span>办公椅</span><small>0.64 × 0.66m</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="bookcase"
                        data-library-category="home" data-library-group="office" data-library-name="书架"
                        data-asset-subcategory="bedroom"><i>▥</i><span>书架</span><small>1.20 × 0.32m</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="easel-board"
                        data-library-category="home" data-library-group="office" data-library-name="画架＋画板"
                        data-asset-subcategory="bedroom"><i>▤</i><span>画架＋画板</span><small>0.75 × 0.83m</small></button>
                    <div class="asset-group-heading" data-asset-heading-category="home" data-library-group="kids">儿童用品</div>
                    <button class="asset-card" type="button" draggable="true" data-item-type="baby-crib"
                        data-library-category="home" data-library-group="kids" data-library-name="婴儿床"
                        data-asset-subcategory="bedroom"><i>▤</i><span>婴儿床</span><small>0.83 × 1.43m</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="rocking-horse"
                        data-library-category="home" data-library-group="kids" data-library-name="玩具木马"
                        data-asset-subcategory="bedroom"><i>▤</i><span>玩具木马</span><small>0.56 × 1.08m</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="child-highchair"
                        data-library-category="home" data-library-group="kids" data-library-name="儿童餐椅"
                        data-asset-subcategory="dining"><i>▤</i><span>儿童餐椅</span><small>0.59 × 0.70m</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="building-block-table"
                        data-library-category="home" data-library-group="kids" data-library-name="积木桌"
                        data-asset-subcategory="kids"><i>▤</i><span>积木桌</span><small>独立模型</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="kids-tent"
                        data-library-category="home" data-library-group="kids" data-library-name="儿童帐篷"
                        data-asset-subcategory="kids"><i>▤</i><span>儿童帐篷</span><small>独立模型</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="kids-slide"
                        data-library-category="home" data-library-group="kids" data-library-name="滑梯"
                        data-asset-subcategory="kids"><i>▤</i><span>滑梯</span><small>独立模型</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="kids-swing"
                        data-library-category="home" data-library-group="kids" data-library-name="秋千"
                        data-asset-subcategory="kids"><i>▤</i><span>秋千</span><small>独立模型</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="ball-pit"
                        data-library-category="home" data-library-group="kids" data-library-name="小型球池"
                        data-asset-subcategory="kids"><i>▤</i><span>小型球池</span><small>独立模型</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="play-kitchen"
                        data-library-category="home" data-library-group="kids" data-library-name="玩具厨房"
                        data-asset-subcategory="kids"><i>▤</i><span>玩具厨房</span><small>独立模型</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="doll-shelf"
                        data-library-category="home" data-library-group="kids" data-library-name="玩偶收纳架"
                        data-asset-subcategory="kids"><i>▤</i><span>玩偶收纳架</span><small>独立模型</small></button>
                    <div class="asset-group-heading" data-asset-heading-category="home" data-library-group="pets">宠物用品</div>
                    <button class="asset-card" type="button" draggable="true" data-item-type="cat-tree"
                        data-library-category="home" data-library-group="pets" data-library-name="猫爬架"
                        data-asset-subcategory="living"><i>▤</i><span>猫爬架</span><small>独立模型</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="pet-bed-bowls"
                        data-library-category="home" data-library-group="pets" data-library-name="宠物窝＋食盆"
                        data-asset-subcategory="living"><i>▤</i><span>宠物窝＋食盆</span><small>独立模型</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="pet-fountain"
                        data-library-category="home" data-library-group="pets" data-library-name="宠物饮水机"
                        data-asset-subcategory="pets"><i>▤</i><span>宠物饮水机</span><small>独立模型</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="pet-feeder"
                        data-library-category="home" data-library-group="pets" data-library-name="自动喂食器"
                        data-asset-subcategory="pets"><i>▤</i><span>自动喂食器</span><small>独立模型</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="litter-tray"
                        data-library-category="home" data-library-group="pets" data-library-name="普通猫砂盆"
                        data-asset-subcategory="pets"><i>▤</i><span>普通猫砂盆</span><small>独立模型</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="smart-litter-box"
                        data-library-category="home" data-library-group="pets" data-library-name="智能猫砂盆"
                        data-asset-subcategory="pets"><i>▤</i><span>智能猫砂盆</span><small>独立模型</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="pet-pen"
                        data-library-category="home" data-library-group="pets" data-library-name="宠物围栏"
                        data-asset-subcategory="pets"><i>▤</i><span>宠物围栏</span><small>独立模型</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="dog-crate"
                        data-library-category="home" data-library-group="pets" data-library-name="狗笼"
                        data-asset-subcategory="pets"><i>▤</i><span>狗笼</span><small>独立模型</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="cat-scratcher"
                        data-library-category="home" data-library-group="pets" data-library-name="猫抓板"
                        data-asset-subcategory="pets"><i>▤</i><span>猫抓板</span><small>独立模型</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="wall-cat-shelves"
                        data-library-category="home" data-library-group="pets" data-library-name="壁挂猫跳台"
                        data-asset-subcategory="pets"><i>▤</i><span>壁挂猫跳台</span><small>独立模型</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="pet-steps"
                        data-library-category="home" data-library-group="pets" data-library-name="宠物台阶"
                        data-asset-subcategory="pets"><i>▤</i><span>宠物台阶</span><small>独立模型</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="pet-stroller"
                        data-library-category="home" data-library-group="pets" data-library-name="宠物推车"
                        data-asset-subcategory="pets"><i>▤</i><span>宠物推车</span><small>独立模型</small></button>
                    <div class="asset-group-heading" data-asset-heading-category="home" data-library-group="plants">室内植物</div>
                    <button class="asset-card" type="button" draggable="true" data-item-type="decor-small-plant"
                        data-library-category="home" data-library-group="plants" data-library-name="小盆栽"
                        data-asset-subcategory="decor"><i>✦</i><span>小盆栽</span><small>0.24 × 0.22m</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="plant"
                        data-library-category="home" data-library-group="plants" data-library-name="绿植"
                        data-asset-subcategory="decor"><i>✦</i><span>绿植</span><small>0.75 × 0.75m</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="plant-monstera"
                        data-library-category="home" data-library-group="plants" data-library-name="龟背竹"
                        data-asset-subcategory="plants"><i>▤</i><span>龟背竹</span><small>独立模型</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="plant-snake"
                        data-library-category="home" data-library-group="plants" data-library-name="虎皮兰"
                        data-asset-subcategory="plants"><i>▤</i><span>虎皮兰</span><small>独立模型</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="plant-palm"
                        data-library-category="home" data-library-group="plants" data-library-name="散尾葵"
                        data-asset-subcategory="plants"><i>▤</i><span>散尾葵</span><small>独立模型</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="plant-rubber"
                        data-library-category="home" data-library-group="plants" data-library-name="橡皮树"
                        data-asset-subcategory="plants"><i>▤</i><span>橡皮树</span><small>独立模型</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="plant-pothos"
                        data-library-category="home" data-library-group="plants" data-library-name="绿萝"
                        data-asset-subcategory="plants"><i>▤</i><span>绿萝</span><small>独立模型</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="flower-orchid"
                        data-library-category="home" data-library-group="plants" data-library-name="蝴蝶兰"
                        data-asset-subcategory="plants"><i>▤</i><span>蝴蝶兰</span><small>独立模型</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="flower-peace-lily"
                        data-library-category="home" data-library-group="plants" data-library-name="白掌"
                        data-asset-subcategory="plants"><i>▤</i><span>白掌</span><small>独立模型</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="flower-anthurium"
                        data-library-category="home" data-library-group="plants" data-library-name="红掌"
                        data-asset-subcategory="plants"><i>▤</i><span>红掌</span><small>独立模型</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="flower-hydrangea"
                        data-library-category="home" data-library-group="plants" data-library-name="绣球花"
                        data-asset-subcategory="plants"><i>▤</i><span>绣球花</span><small>独立模型</small></button>
                    <div class="asset-group-heading" data-asset-heading-category="home" data-library-group="decor">生活装饰</div>
                    <button class="asset-card" type="button" draggable="true" data-item-type="decor-books"
                        data-library-category="home" data-library-group="decor" data-library-name="书本组合"
                        data-asset-subcategory="decor"><i>▤</i><span>书本组合</span><small>0.28 × 0.21m</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="decor-vase"
                        data-library-category="home" data-library-group="decor" data-library-name="陶瓷花瓶"
                        data-asset-subcategory="decor"><i>⚘</i><span>陶瓷花瓶</span><small>0.23 × 0.15m</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="decor-tea-tray"
                        data-library-category="home" data-library-group="decor" data-library-name="托盘杯子"
                        data-asset-subcategory="decor"><i>☕</i><span>托盘杯子</span><small>0.34 × 0.23m</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="decor-tissue-box"
                        data-library-category="home" data-library-group="decor" data-library-name="纸巾盒"
                        data-asset-subcategory="decor"><i>▱</i><span>纸巾盒</span><small>0.23 × 0.13m</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="rug"
                        data-library-category="home" data-library-group="decor" data-library-name="地毯"
                        data-asset-subcategory="decor"><i>▨</i><span>地毯</span><small>2.00 × 1.40m</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="aquarium"
                        data-library-category="home" data-library-group="decor" data-library-name="鱼缸"
                        data-asset-subcategory="decor"><i>▣</i><span>鱼缸</span><small>1.50 × 0.55m</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="round-rug"
                        data-library-category="home" data-library-group="decor" data-library-name="圆形地毯"
                        data-asset-subcategory="decor"><i>▤</i><span>圆形地毯</span><small>独立模型</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="wall-art"
                        data-library-category="home" data-library-group="decor" data-library-name="挂画"
                        data-asset-subcategory="decor"><i>▤</i><span>挂画</span><small>0.64 × 0.04m</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="wall-clock"
                        data-library-category="home" data-library-group="decor" data-library-name="挂钟"
                        data-asset-subcategory="decor"><i>◉</i><span>挂钟</span><small>0.36 × 0.06m</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="desktop-frame"
                        data-library-category="home" data-library-group="decor" data-library-name="桌面相框"
                        data-asset-subcategory="decor"><i>▤</i><span>桌面相框</span><small>0.22 × 0.13m</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="pillow-set"
                        data-library-category="home" data-library-group="decor" data-library-name="独立抱枕组合"
                        data-asset-subcategory="decor"><i>▤</i><span>独立抱枕组合</span><small>独立模型</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="sofa-throw"
                        data-library-category="home" data-library-group="decor" data-library-name="沙发毯"
                        data-asset-subcategory="decor"><i>▤</i><span>沙发毯</span><small>独立模型</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="floor-sculpture"
                        data-library-category="home" data-library-group="decor" data-library-name="落地雕塑"
                        data-asset-subcategory="decor"><i>▤</i><span>落地雕塑</span><small>独立模型</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="decorative-plate"
                        data-library-category="home" data-library-group="decor" data-library-name="装饰盘"
                        data-asset-subcategory="decor"><i>▤</i><span>装饰盘</span><small>独立模型</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="dried-flowers"
                        data-library-category="home" data-library-group="decor" data-library-name="干花花束"
                        data-asset-subcategory="decor"><i>▤</i><span>干花花束</span><small>独立模型</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="candlestick"
                        data-library-category="home" data-library-group="decor" data-library-name="烛台"
                        data-asset-subcategory="decor"><i>▤</i><span>烛台</span><small>独立模型</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="decorative-lantern"
                        data-library-category="home" data-library-group="decor" data-library-name="装饰灯笼"
                        data-asset-subcategory="decor"><i>▤</i><span>装饰灯笼</span><small>独立模型</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="trophy"
                        data-library-category="home" data-library-group="decor" data-library-name="奖杯"
                        data-asset-subcategory="decor"><i>▤</i><span>奖杯</span><small>独立模型</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="figurine-set"
                        data-library-category="home" data-library-group="decor" data-library-name="手办组合"
                        data-asset-subcategory="decor"><i>▤</i><span>手办组合</span><small>独立模型</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="mural"
                        data-library-category="home" data-library-group="decor" data-library-name="壁画"
                        data-asset-subcategory="decor"><i>❐</i><span>壁画</span><small>1.20 × 0.80m</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="featurewall"
                        data-library-category="home" data-library-group="decor" data-library-name="背景墙"
                        data-asset-subcategory="decor"><i>❏</i><span>背景墙</span><small>3.00 × 2.40m</small></button>
                    <div class="asset-group-heading" data-asset-heading-category="home" data-library-group="fitness">健身娱乐</div>
                    <button class="asset-card" type="button" draggable="true" data-item-type="pool-table"
                        data-library-category="home" data-library-group="fitness" data-library-name="台球桌"
                        data-asset-subcategory="living"><i>▤</i><span>台球桌</span><small>2.54 × 1.42m</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="mahjong-table"
                        data-library-category="home" data-library-group="fitness" data-library-name="麻将桌"
                        data-asset-subcategory="living"><i>▤</i><span>麻将桌</span><small>0.94 × 0.94m</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="ping-pong-table"
                        data-library-category="home" data-library-group="fitness" data-library-name="乒乓球桌"
                        data-asset-subcategory="living"><i>▤</i><span>乒乓球桌</span><small>1.68 × 2.74m</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="dartboard"
                        data-library-category="home" data-library-group="fitness" data-library-name="飞镖靶"
                        data-asset-subcategory="decor"><i>◉</i><span>飞镖靶</span><small>0.47 × 0.20m</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="yoga-set"
                        data-library-category="home" data-library-group="fitness" data-library-name="瑜伽垫＋健身球"
                        data-asset-subcategory="bedroom"><i>▤</i><span>瑜伽垫＋健身球</span><small>1.36 × 1.80m</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="dumbbell-rack"
                        data-library-category="home" data-library-group="fitness" data-library-name="哑铃架＋哑铃"
                        data-asset-subcategory="bedroom"><i>▤</i><span>哑铃架＋哑铃</span><small>1.05 × 0.60m</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="spin-bike"
                        data-library-category="home" data-library-group="fitness" data-library-name="动感单车"
                        data-asset-subcategory="fitness"><i>▤</i><span>动感单车</span><small>独立模型</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="rowing-machine"
                        data-library-category="home" data-library-group="fitness" data-library-name="划船机"
                        data-asset-subcategory="fitness"><i>▤</i><span>划船机</span><small>独立模型</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="weight-bench"
                        data-library-category="home" data-library-group="fitness" data-library-name="健身长凳"
                        data-asset-subcategory="fitness"><i>▤</i><span>健身长凳</span><small>独立模型</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="barbell-rack"
                        data-library-category="home" data-library-group="fitness" data-library-name="杠铃架"
                        data-asset-subcategory="fitness"><i>▤</i><span>杠铃架</span><small>独立模型</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="punching-bag"
                        data-library-category="home" data-library-group="fitness" data-library-name="拳击沙袋"
                        data-asset-subcategory="fitness"><i>▤</i><span>拳击沙袋</span><small>独立模型</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="pilates-reformer"
                        data-library-category="home" data-library-group="fitness" data-library-name="普拉提床"
                        data-asset-subcategory="fitness"><i>▤</i><span>普拉提床</span><small>独立模型</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="foosball-table"
                        data-library-category="home" data-library-group="fitness" data-library-name="桌上足球"
                        data-asset-subcategory="fitness"><i>▤</i><span>桌上足球</span><small>独立模型</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="air-hockey-table"
                        data-library-category="home" data-library-group="fitness" data-library-name="桌上冰球"
                        data-asset-subcategory="fitness"><i>▤</i><span>桌上冰球</span><small>独立模型</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="racing-cockpit"
                        data-library-category="home" data-library-group="fitness" data-library-name="赛车模拟座舱"
                        data-asset-subcategory="fitness"><i>▤</i><span>赛车模拟座舱</span><small>独立模型</small></button>
                    <div class="asset-group-heading" data-asset-heading-category="home" data-library-group="architecture">建筑与交通</div>
                    <button class="asset-card" type="button" draggable="true" data-item-type="stairs"
                        data-library-category="home" data-library-group="architecture" data-library-name="楼梯"
                        data-asset-subcategory="structure"><i>⇧</i><span>楼梯</span><small>1.00 × 2.80m</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="steelstairs"
                        data-library-category="home" data-library-group="architecture" data-library-name="钢楼梯"
                        data-asset-subcategory="structure"><i>⇧</i><span>钢楼梯</span><small>1.86 × 2.93m</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="glassstairs"
                        data-library-category="home" data-library-group="architecture" data-library-name="玻璃楼梯"
                        data-asset-subcategory="structure"><i>⇧</i><span>玻璃楼梯</span><small>2.51 × 2.84m</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="floatingstairs"
                        data-library-category="home" data-library-group="architecture" data-library-name="悬空楼梯"
                        data-asset-subcategory="structure"><i>⇧</i><span>悬空楼梯</span><small>0.97 × 2.25m</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="spiral-stairs"
                        data-library-category="home" data-library-group="architecture" data-library-name="旋转楼梯"
                        data-asset-subcategory="structure"><i>↻</i><span>旋转楼梯</span><small>2.00 × 2.00m</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="pillar"
                        data-library-category="home" data-library-group="architecture" data-library-name="柱子"
                        data-asset-subcategory="structure"><i>▣</i><span>柱子</span><small>0.45 × 0.45m</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="beam"
                        data-library-category="home" data-library-group="architecture" data-library-name="梁"
                        data-asset-subcategory="structure" title="横梁：可调长宽高与离地高度，支持两点放置与墙柱吸附"><i>▬</i><span>横梁</span><small>3.00 × 0.24m</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="smallcar"
                        data-library-category="home" data-library-group="architecture" data-library-name="小汽车"
                        data-asset-subcategory="structure"><i>◆</i><span>小汽车</span><small>2.19 × 5.01m</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="suv"
                        data-library-category="home" data-library-group="architecture" data-library-name="SUV"
                        data-asset-subcategory="structure"><i>◆</i><span>SUV</span><small>2.09 × 4.76m</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="scooter"
                        data-library-category="home" data-library-group="architecture" data-library-name="踏板车"
                        data-asset-subcategory="structure"><i>◆</i><span>踏板车</span><small>0.77 × 1.90m</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="elevator"
                        data-library-category="home" data-library-group="architecture" data-library-name="电梯"
                        data-asset-subcategory="structure"><i>⇧</i><span>电梯</span><small>1.40 × 1.52m</small></button>
                    <div class="asset-group-heading" data-asset-heading-category="home" data-library-group="media">影音设备</div>
                    <button class="asset-card" type="button" draggable="true" data-item-type="piano"
                        data-library-category="home" data-library-group="media" data-library-name="钢琴"
                        data-asset-subcategory="living"><i>▰</i><span>钢琴</span><small>1.80 × 1.80m</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="guitar-stand"
                        data-library-category="home" data-library-group="media" data-library-name="吉他＋支架"
                        data-asset-subcategory="living"><i>▤</i><span>吉他＋支架</span><small>0.46 × 0.48m</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="drum-kit"
                        data-library-category="home" data-library-group="media" data-library-name="架子鼓"
                        data-asset-subcategory="living"><i>▤</i><span>架子鼓</span><small>1.83 × 1.44m</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="keyboard-stand"
                        data-library-category="home" data-library-group="media" data-library-name="电子琴＋支架"
                        data-asset-subcategory="living"><i>▤</i><span>电子琴＋支架</span><small>1.03 × 0.36m</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="cello-stand"
                        data-library-category="home" data-library-group="media" data-library-name="大提琴＋支架"
                        data-asset-subcategory="living"><i>▤</i><span>大提琴＋支架</span><small>0.55 × 0.55m</small></button>
                    <div class="asset-group-heading" data-asset-heading-category="home" data-library-group="laundry">洗衣烘干</div>
                    <button class="asset-card" type="button" draggable="true" data-item-type="laundry-basket"
                        data-library-category="home" data-library-group="laundry" data-library-name="洗衣篮"
                        data-asset-subcategory="dining"><i>▤</i><span>洗衣篮</span><small>独立模型</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="single-rail-rack"
                        data-library-category="home" data-library-group="laundry" data-library-name="单杆晾衣架"
                        data-asset-subcategory="dining"><i>▤</i><span>单杆晾衣架</span><small>独立模型</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="drying-rack"
                        data-library-category="home" data-library-group="laundry" data-library-name="落地晾衣架"
                        data-asset-subcategory="dining"><i>▤</i><span>落地晾衣架</span><small>独立模型</small></button>
                    <div class="asset-group-heading" data-asset-heading-category="home" data-library-group="cleaning">清洁设备</div>
                    <button class="asset-card" type="button" draggable="true" data-item-type="trash-bin"
                        data-library-category="home" data-library-group="cleaning" data-library-name="垃圾桶"
                        data-asset-subcategory="dining"><i>▤</i><span>垃圾桶</span><small>0.32 × 0.34m</small></button>
                    <div class="asset-group-heading" data-asset-heading-category="appliance" data-library-group="pets">宠物用品</div>
                    <button class="asset-card" type="button" draggable="true" data-item-type="pet-dryer"
                        data-library-category="appliance" data-library-group="pets" data-library-name="宠物烘干机"
                        data-asset-subcategory="environment"><i>▤</i><span>宠物烘干机</span><small>独立模型</small></button>
                    <div class="asset-group-heading" data-asset-heading-category="appliance" data-library-group="fitness">健身娱乐</div>
                    <button class="asset-card" type="button" draggable="true" data-item-type="treadmill"
                        data-library-category="appliance" data-library-group="fitness" data-library-name="跑步机"
                        data-asset-subcategory="environment"><i>▤</i><span>跑步机</span><small>0.82 × 1.78m</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="elliptical"
                        data-library-category="appliance" data-library-group="fitness" data-library-name="椭圆机"
                        data-asset-subcategory="environment"><i>▤</i><span>椭圆机</span><small>0.82 × 1.32m</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="arcade-machine"
                        data-library-category="appliance" data-library-group="fitness" data-library-name="游戏街机"
                        data-asset-subcategory="office"><i>▤</i><span>游戏街机</span><small>0.75 × 0.80m</small></button>
                    <div class="asset-group-heading" data-asset-heading-category="appliance" data-library-group="media">影音设备</div>
                    <button class="asset-card" type="button" draggable="true" data-item-type="tv"
                        data-library-category="appliance" data-library-group="media" data-library-name="电视"
                        data-asset-subcategory="media"><i>▭</i><span>电视</span><small>1.50 × 0.18m</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="speaker"
                        data-library-category="appliance" data-library-group="media" data-library-name="智能音响"
                        data-asset-subcategory="media"><i>◉</i><span>智能音响</span><small>0.17 × 0.17m</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="ps5"
                        data-library-category="appliance" data-library-group="media" data-library-name="PS5"
                        data-asset-subcategory="office"><i>▤</i><span>PS5</span><small>独立模型</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="xbox-series-x"
                        data-library-category="appliance" data-library-group="media" data-library-name="Xbox Series X"
                        data-asset-subcategory="office"><i>▤</i><span>Xbox Series X</span><small>独立模型</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="switch-console"
                        data-library-category="appliance" data-library-group="media" data-library-name="Switch 游戏机"
                        data-asset-subcategory="office"><i>▤</i><span>Switch 游戏机</span><small>独立模型</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="soundbar"
                        data-library-category="appliance" data-library-group="media" data-library-name="长条音响"
                        data-asset-subcategory="media"><i>▤</i><span>长条音响</span><small>独立模型</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="tower-speaker"
                        data-library-category="appliance" data-library-group="media" data-library-name="立式音响"
                        data-asset-subcategory="media"><i>▤</i><span>立式音响</span><small>独立模型</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="projector"
                        data-library-category="appliance" data-library-group="media" data-library-name="投影仪"
                        data-asset-subcategory="media"><i>▤</i><span>投影仪</span><small>独立模型</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="projection-screen"
                        data-library-category="appliance" data-library-group="media" data-library-name="投影幕布"
                        data-asset-subcategory="media"><i>▤</i><span>投影幕布</span><small>独立模型</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="turntable"
                        data-library-category="appliance" data-library-group="media" data-library-name="唱片机"
                        data-asset-subcategory="media"><i>▤</i><span>唱片机</span><small>独立模型</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="electric-fireplace"
                        data-library-category="appliance" data-library-group="media" data-library-name="电壁炉"
                        data-asset-subcategory="media"><i>▤</i><span>电壁炉</span><small>独立模型</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="magazine-rack"
                        data-library-category="appliance" data-library-group="media" data-library-name="杂志架"
                        data-asset-subcategory="media"><i>▤</i><span>杂志架</span><small>独立模型</small></button>
                    <div class="asset-group-heading" data-asset-heading-category="appliance" data-library-group="kitchen-devices">厨房电器</div>
                    <button class="asset-card" type="button" draggable="true" data-item-type="fridge"
                        data-library-category="appliance" data-library-group="kitchen-devices" data-library-name="冰箱"
                        data-asset-subcategory="kitchen"><i>▯</i><span>冰箱</span><small>0.75 × 0.72m</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="disinfection-cabinet"
                        data-library-category="appliance" data-library-group="kitchen-devices" data-library-name="消毒柜"
                        data-asset-subcategory="kitchen"><i>▤</i><span>消毒柜</span><small>独立模型</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="water-purifier"
                        data-library-category="appliance" data-library-group="kitchen-devices" data-library-name="净水器主机"
                        data-asset-subcategory="kitchen"><i>▤</i><span>净水器主机</span><small>独立模型</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="rangehood"
                        data-library-category="appliance" data-library-group="kitchen-devices" data-library-name="油烟机"
                        data-asset-subcategory="kitchen"><i>◢</i><span>油烟机</span><small>0.90 × 0.45m</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="dishwasher"
                        data-library-category="appliance" data-library-group="kitchen-devices" data-library-name="洗碗机"
                        data-asset-subcategory="kitchen"><i>▤</i><span>洗碗机</span><small>0.60 × 0.60m</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="steamoven"
                        data-library-category="appliance" data-library-group="kitchen-devices" data-library-name="蒸烤箱"
                        data-asset-subcategory="kitchen"><i>▣</i><span>蒸烤箱</span><small>0.60 × 0.55m</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="microwave"
                        data-library-category="appliance" data-library-group="kitchen-devices" data-library-name="微波炉"
                        data-asset-subcategory="kitchen"><i>▭</i><span>微波炉</span><small>0.52 × 0.42m</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="ricecooker"
                        data-library-category="appliance" data-library-group="kitchen-devices" data-library-name="电饭煲"
                        data-asset-subcategory="kitchen"><i>◉</i><span>电饭煲</span><small>0.28 × 0.32m</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="coffee-machine"
                        data-library-category="appliance" data-library-group="kitchen-devices" data-library-name="咖啡机"
                        data-asset-subcategory="kitchen-devices"><i>▤</i><span>咖啡机</span><small>独立模型</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="pressure-cooker"
                        data-library-category="appliance" data-library-group="kitchen-devices" data-library-name="电压力锅"
                        data-asset-subcategory="kitchen-devices"><i>▤</i><span>电压力锅</span><small>独立模型</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="air-fryer"
                        data-library-category="appliance" data-library-group="kitchen-devices" data-library-name="空气炸锅"
                        data-asset-subcategory="kitchen-devices"><i>▤</i><span>空气炸锅</span><small>独立模型</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="power-blender"
                        data-library-category="appliance" data-library-group="kitchen-devices" data-library-name="破壁机"
                        data-asset-subcategory="kitchen-devices"><i>▤</i><span>破壁机</span><small>独立模型</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="juicer"
                        data-library-category="appliance" data-library-group="kitchen-devices" data-library-name="榨汁机"
                        data-asset-subcategory="kitchen-devices"><i>▤</i><span>榨汁机</span><small>独立模型</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="bread-maker"
                        data-library-category="appliance" data-library-group="kitchen-devices" data-library-name="面包机"
                        data-asset-subcategory="kitchen-devices"><i>▤</i><span>面包机</span><small>独立模型</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="stand-mixer"
                        data-library-category="appliance" data-library-group="kitchen-devices" data-library-name="厨师机"
                        data-asset-subcategory="kitchen-devices"><i>▤</i><span>厨师机</span><small>独立模型</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="toaster"
                        data-library-category="appliance" data-library-group="kitchen-devices" data-library-name="吐司机"
                        data-asset-subcategory="kitchen-devices"><i>▤</i><span>吐司机</span><small>独立模型</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="electric-kettle"
                        data-library-category="appliance" data-library-group="kitchen-devices" data-library-name="电热水壶"
                        data-asset-subcategory="kitchen-devices"><i>▤</i><span>电热水壶</span><small>独立模型</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="health-kettle"
                        data-library-category="appliance" data-library-group="kitchen-devices" data-library-name="养生壶"
                        data-asset-subcategory="kitchen-devices"><i>▤</i><span>养生壶</span><small>独立模型</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="induction-hob"
                        data-library-category="appliance" data-library-group="kitchen-devices" data-library-name="电磁炉"
                        data-asset-subcategory="kitchen-devices"><i>▤</i><span>电磁炉</span><small>独立模型</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="ceramic-hob"
                        data-library-category="appliance" data-library-group="kitchen-devices" data-library-name="电陶炉"
                        data-asset-subcategory="kitchen-devices"><i>▤</i><span>电陶炉</span><small>独立模型</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="food-steamer"
                        data-library-category="appliance" data-library-group="kitchen-devices" data-library-name="电蒸锅"
                        data-asset-subcategory="kitchen-devices"><i>▤</i><span>电蒸锅</span><small>独立模型</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="multi-cooker"
                        data-library-category="appliance" data-library-group="kitchen-devices" data-library-name="多功能料理锅"
                        data-asset-subcategory="kitchen-devices"><i>▤</i><span>多功能料理锅</span><small>独立模型</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="coffee-grinder"
                        data-library-category="appliance" data-library-group="kitchen-devices" data-library-name="咖啡磨豆机"
                        data-asset-subcategory="kitchen-devices"><i>▤</i><span>咖啡磨豆机</span><small>独立模型</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="freezer"
                        data-library-category="appliance" data-library-group="kitchen-devices" data-library-name="冰柜"
                        data-asset-subcategory="kitchen-devices"><i>▭</i><span>冰柜</span><small>1.05 × 0.60m</small></button>
                    <div class="asset-group-heading" data-asset-heading-category="appliance" data-library-group="laundry">洗衣烘干</div>
                    <button class="asset-card" type="button" draggable="true" data-item-type="airer"
                        data-library-category="appliance" data-library-group="laundry" data-library-name="电动晾衣架"
                        data-asset-subcategory="environment"><i>↕</i><span>电动晾衣架</span><small>安装与伸展可调</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="washer"
                        data-library-category="appliance" data-library-group="laundry" data-library-name="洗衣机"
                        data-asset-subcategory="laundry"><i>◉</i><span>洗衣机</span><small>0.60 × 0.65m</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="dryer"
                        data-library-category="appliance" data-library-group="laundry" data-library-name="烘干机"
                        data-asset-subcategory="laundry"><i>◎</i><span>烘干机</span><small>0.60 × 0.65m</small></button>
                    <div class="asset-group-heading" data-asset-heading-category="appliance" data-library-group="cleaning">清洁设备</div>
                    <button class="asset-card" type="button" draggable="true" data-item-type="robotvacuum"
                        data-library-category="appliance" data-library-group="cleaning" data-library-name="扫地机器人"
                        data-asset-subcategory="environment"><i>◎</i><span>扫地机器人</span><small>0.55 × 0.50m</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="floor-washer"
                        data-library-category="appliance" data-library-group="cleaning" data-library-name="洗地机"
                        data-asset-subcategory="cleaning"><i>▤</i><span>洗地机</span><small>独立模型</small></button>
                    <div class="asset-group-heading" data-asset-heading-category="appliance" data-library-group="office-devices">办公数码</div>
                    <button class="asset-card" type="button" draggable="true" data-item-type="desktop"
                        data-library-category="appliance" data-library-group="office-devices" data-library-name="台式电脑"
                        data-asset-subcategory="office"><i>▣</i><span>台式电脑</span><small>0.72 × 0.32m</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="printer"
                        data-library-category="appliance" data-library-group="office-devices" data-library-name="打印机"
                        data-asset-subcategory="office"><i>▤</i><span>打印机</span><small>0.44 × 0.36m</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="laptop"
                        data-library-category="appliance" data-library-group="office-devices" data-library-name="笔记本电脑"
                        data-asset-subcategory="office"><i>⌨</i><span>笔记本电脑</span><small>0.36 × 0.28m</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="nas"
                        data-library-category="appliance" data-library-group="office-devices" data-library-name="NAS"
                        data-asset-subcategory="office"><i>▦</i><span>NAS</span><small>0.28 × 0.24m</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="smart-socket-86"
                        data-library-category="appliance" data-library-group="office-devices" data-library-name="86 型智能插座"
                        data-asset-subcategory="office"><i>▣</i><span>86 型智能插座</span><small>86 × 86 × 12mm</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="router"
                        data-library-category="appliance" data-library-group="office-devices" data-library-name="路由器"
                        data-asset-subcategory="office"><i>▤</i><span>路由器</span><small>0.29 × 0.18m</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="home-network-cabinet"
                        data-library-category="appliance" data-library-group="office-devices" data-library-name="家用网络机柜"
                        data-asset-subcategory="office"><i>▤</i><span>家用网络机柜</span><small>0.55 × 0.46m</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="smart-display-wall"
                        data-library-category="appliance" data-library-group="media" data-library-name="智慧屏上墙"
                        data-asset-subcategory="media"><i>▤</i><span>智慧屏上墙</span><small>独立模型</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="smart-display"
                        data-library-category="appliance" data-library-group="office-devices" data-library-name="智慧屏"
                        data-asset-subcategory="office"><i>▤</i><span>智慧屏</span><small>独立模型</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="3d-printer"
                        data-library-category="appliance" data-library-group="office-devices" data-library-name="3D 打印机"
                        data-asset-subcategory="office"><i>▤</i><span>3D 打印机</span><small>0.46 × 0.46m</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="dual-monitors"
                        data-library-category="appliance" data-library-group="office-devices" data-library-name="双屏显示器"
                        data-asset-subcategory="office-devices"><i>▤</i><span>双屏显示器</span><small>独立模型</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="paper-shredder"
                        data-library-category="appliance" data-library-group="office-devices" data-library-name="碎纸机"
                        data-asset-subcategory="office-devices"><i>▤</i><span>碎纸机</span><small>独立模型</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="scanner"
                        data-library-category="appliance" data-library-group="office-devices" data-library-name="扫描仪"
                        data-asset-subcategory="office-devices"><i>▤</i><span>扫描仪</span><small>独立模型</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="drawing-tablet"
                        data-library-category="appliance" data-library-group="office-devices" data-library-name="绘图板"
                        data-asset-subcategory="office-devices"><i>▤</i><span>绘图板</span><small>独立模型</small></button>
                    <div class="asset-group-heading" data-asset-heading-category="appliance" data-library-group="environment">环境设备</div>
                    <button class="asset-card" type="button" draggable="true" data-item-type="camera"
                        data-library-category="appliance" data-library-group="environment" data-library-name="摄像头"
                        data-asset-subcategory="media"><i>◉</i><span>摄像头</span><small>0.12 × 0.12m</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="presence"
                        data-library-category="appliance" data-library-group="environment" data-library-name="人体传感器"
                        data-asset-subcategory="media"><i>◌</i><span>人体传感器</span><small>0.065 × 0.065m</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="wallac"
                        data-library-category="appliance" data-library-group="environment" data-library-name="挂机空调"
                        data-asset-subcategory="environment"><i>▬</i><span>挂机空调</span><small>0.90 × 0.22m</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="floorac"
                        data-library-category="appliance" data-library-group="environment" data-library-name="柜机空调"
                        data-asset-subcategory="environment"><i>◉</i><span>柜机空调</span><small>0.42 × 0.42m</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="fan"
                        data-library-category="appliance" data-library-group="environment" data-library-name="电风扇"
                        data-asset-subcategory="environment"><i>◉</i><span>电风扇</span><small>杆高可调</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="airpurifier"
                        data-library-category="appliance" data-library-group="environment" data-library-name="空气净化器"
                        data-asset-subcategory="environment"><i>◌</i><span>空气净化器</span><small>0.34 × 0.34m</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="humidifier"
                        data-library-category="appliance" data-library-group="environment" data-library-name="加湿器"
                        data-asset-subcategory="environment"><i>▤</i><span>加湿器</span><small>0.21 × 0.22m</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="dehumidifier"
                        data-library-category="appliance" data-library-group="environment" data-library-name="除湿机"
                        data-asset-subcategory="environment"><i>▤</i><span>除湿机</span><small>0.34 × 0.26m</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="heater"
                        data-library-category="appliance" data-library-group="environment" data-library-name="取暖器"
                        data-asset-subcategory="environment"><i>▤</i><span>取暖器</span><small>0.52 × 0.29m</small></button>
                    <!-- 取暖壁挂炉：程序化建模（无 GLB），尺寸与 `HEATING_BOILER_SIZE` 同一口径。 -->
                    <button class="asset-card" type="button" draggable="true" data-item-type="heating-boiler"
                        data-library-category="appliance" data-library-group="environment" data-library-name="取暖壁挂炉"
                        data-asset-subcategory="environment"><i>▥</i><span>取暖壁挂炉</span><small>0.46 × 0.25m</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="airoutlet"
                        data-library-category="appliance" data-library-group="environment" data-library-name="空调出风口"
                        data-asset-subcategory="environment"><i>▥</i><span>空调出风口</span><small>0.19 × 2.00m</small></button>
                    <!-- 浴霸：程序化建模（无 GLB），原点为顶部安装面，几何向下延伸。 -->
                    <button class="asset-card" type="button" draggable="true" data-item-type="bath-heater"
                        data-library-category="appliance" data-library-group="environment" data-library-name="浴霸"
                        data-asset-subcategory="environment"><i>▤</i><span>浴霸</span><small>0.60 × 0.30m</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="ceiling-fan"
                        data-library-category="appliance" data-library-group="environment" data-library-name="吊扇"
                        data-asset-subcategory="environment"><i>◉</i><span>吊扇</span><small>1.32 × 1.32m</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="exhaust-fan"
                        data-library-category="appliance" data-library-group="environment" data-library-name="排气扇"
                        data-asset-subcategory="environment"><i>◉</i><span>排气扇</span><small>0.34 × 0.16m</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="aroma-diffuser"
                        data-library-category="appliance" data-library-group="environment" data-library-name="香氛机"
                        data-asset-subcategory="environment"><i>▤</i><span>香氛机</span><small>独立模型</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="electric-valve"
                        data-library-category="appliance" data-library-group="environment" data-library-name="电动阀门"
                        data-asset-subcategory="environment"><i>▤</i><span>电动阀门</span><small>独立模型</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="electric-meter"
                        data-library-category="appliance" data-library-group="environment" data-library-name="电表"
                        data-asset-subcategory="environment"><i>▤</i><span>电表</span><small>壁挂数字表</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="gas-meter"
                        data-library-category="appliance" data-library-group="environment" data-library-name="燃气表"
                        data-asset-subcategory="environment"><i>▣</i><span>燃气表</span><small>顶部双接头</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="water-meter"
                        data-library-category="appliance" data-library-group="environment" data-library-name="水表"
                        data-asset-subcategory="water"><i>◉</i><span>水表</span><small>圆盘黄铜接头</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="storagewaterheater"
                        data-library-category="appliance" data-library-group="environment" data-library-name="储水式热水器"
                        data-asset-subcategory="water"><i>◉</i><span>储水式热水器</span><small>0.86 × 0.46m</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="gaswaterheater"
                        data-library-category="appliance" data-library-group="environment" data-library-name="燃气热水器"
                        data-asset-subcategory="water"><i>▯</i><span>燃气热水器</span><small>0.42 × 0.22m</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="pipelinewaterpurifier"
                        data-library-category="appliance" data-library-group="environment" data-library-name="管线机"
                        data-asset-subcategory="water"><i>▥</i><span>管线机</span><small>0.62 × 0.20m</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="tea_bar_machine"
                        data-library-category="appliance" data-library-group="environment" data-library-name="茶吧机"
                        data-asset-subcategory="water"><i>▤</i><span>茶吧机</span><small>0.62 × 0.48m</small></button>
                    <div class="asset-group-heading" data-asset-heading-category="appliance" data-library-group="lighting-decor">装饰灯具</div>
                    <button class="asset-card" type="button" draggable="true" data-item-type="floorlamp"
                        data-library-category="appliance" data-library-group="lighting-decor" data-library-name="落地灯"
                        data-asset-subcategory="environment"><i>⌁</i><span>落地灯</span><small>1.35 × 0.50m</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="walllamp"
                        data-library-category="appliance" data-library-group="lighting-decor" data-library-name="壁灯"
                        data-asset-subcategory="environment"><i>◒</i><span>壁灯</span><small>0.30 × 0.22m</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="up-down-wall-lamp"
                        data-library-category="appliance" data-library-group="lighting-decor" data-library-name="上下出光壁灯"
                        data-asset-subcategory="environment"><i>▤</i><span>上下出光壁灯</span><small>独立模型</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="table-lamp"
                        data-library-category="appliance" data-library-group="lighting-decor" data-library-name="台灯"
                        data-asset-subcategory="environment"><i>▤</i><span>台灯</span><small>0.28 × 0.28m</small></button>
                    <div class="asset-group-heading" data-asset-heading-category="courtyard" data-library-group="courtyard-0">庭院植物</div>
                    <button class="asset-card" type="button" draggable="true" data-item-type="garden-tree"
                        data-library-category="courtyard" data-library-group="courtyard-0" data-library-name="庭院乔木"
                        data-asset-subcategory="courtyard-0"><i>♣</i><span>庭院乔木</span><small>2.20 × 2.10m</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="garden-tree-rounded"
                        data-library-category="courtyard" data-library-group="courtyard-0" data-library-name="圆冠乔木"
                        data-asset-subcategory="courtyard-0"><i>♣</i><span>圆冠乔木</span><small>2.10 × 2.10m</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="garden-tree-columnar"
                        data-library-category="courtyard" data-library-group="courtyard-0" data-library-name="柱形乔木"
                        data-asset-subcategory="courtyard-0"><i>♠</i><span>柱形乔木</span><small>1.00 × 1.00m</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="garden-tree-multistem"
                        data-library-category="courtyard" data-library-group="courtyard-0" data-library-name="多干小乔木"
                        data-asset-subcategory="courtyard-0"><i>♣</i><span>多干小乔木</span><small>2.10 × 1.80m</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="garden-conifer"
                        data-library-category="courtyard" data-library-group="courtyard-0" data-library-name="景观松树"
                        data-asset-subcategory="courtyard-0"><i>♠</i><span>景观松树</span><small>1.50 × 1.50m</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="garden-conifer-layered"
                        data-library-category="courtyard" data-library-group="courtyard-0" data-library-name="层叠景松"
                        data-asset-subcategory="courtyard-0"><i>♠</i><span>层叠景松</span><small>2.00 × 1.65m</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="garden-bamboo-dense"
                        data-library-category="courtyard" data-library-group="courtyard-0" data-library-name="浓密竹丛"
                        data-asset-subcategory="courtyard-0"><i>♧</i><span>浓密竹丛</span><small>1.20 × 1.00m</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="garden-shrub"
                        data-library-category="courtyard" data-library-group="courtyard-0" data-library-name="灌木丛"
                        data-asset-subcategory="courtyard-0"><i>♣</i><span>灌木丛</span><small>0.95 × 0.85m</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="garden-shrub-low"
                        data-library-category="courtyard" data-library-group="courtyard-0" data-library-name="低矮圆灌木"
                        data-asset-subcategory="courtyard-0"><i>♣</i><span>低矮圆灌木</span><small>1.10 × 0.90m</small></button>
                    <div class="asset-group-heading" data-asset-heading-category="courtyard" data-library-group="courtyard-1">庭院家具</div>
                    <button class="asset-card" type="button" draggable="true" data-item-type="garden-planter"
                        data-library-category="courtyard" data-library-group="courtyard-1" data-library-name="长条花箱"
                        data-asset-subcategory="courtyard-1"><i>❀</i><span>长条花箱</span><small>1.50 × 0.50m</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="garden-planter-trough"
                        data-library-category="courtyard" data-library-group="courtyard-1" data-library-name="石质长花槽"
                        data-asset-subcategory="courtyard-1"><i>▤</i><span>石质长花槽</span><small>1.60 × 0.55m</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="garden-flowerbed"
                        data-library-category="courtyard" data-library-group="courtyard-1" data-library-name="花坛"
                        data-asset-subcategory="courtyard-1"><i>✿</i><span>花坛</span><small>1.40 × 0.80m</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="garden-flowers"
                        data-library-category="courtyard" data-library-group="courtyard-1" data-library-name="花朵组团"
                        data-asset-subcategory="courtyard-1"><i>✿</i><span>花朵组团</span><small>0.90 × 0.75m</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="garden-flowers-wild"
                        data-library-category="courtyard" data-library-group="courtyard-1" data-library-name="野花组团"
                        data-asset-subcategory="courtyard-1"><i>✿</i><span>野花组团</span><small>1.10 × 0.90m</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="garden-round-planter"
                        data-library-category="courtyard" data-library-group="courtyard-1" data-library-name="圆形灌木花盆"
                        data-asset-subcategory="courtyard-1"><i>♣</i><span>圆形灌木花盆</span><small>0.75 × 0.75m</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="garden-planter-square"
                        data-library-category="courtyard" data-library-group="courtyard-1" data-library-name="方形花盆"
                        data-asset-subcategory="courtyard-1"><i>▣</i><span>方形花盆</span><small>0.70 × 0.70m</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="garden-large-planter"
                        data-library-category="courtyard" data-library-group="courtyard-1" data-library-name="高盆观叶植物"
                        data-asset-subcategory="courtyard-1"><i>✧</i><span>高盆观叶植物</span><small>0.70 × 0.70m</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="garden-vegetable-bed"
                        data-library-category="courtyard" data-library-group="courtyard-1" data-library-name="菜圃模块"
                        data-asset-subcategory="courtyard-1"><i>✿</i><span>菜圃模块</span><small>1.50 × 1.00m</small></button>
                    <div class="asset-group-heading" data-asset-heading-category="courtyard" data-library-group="courtyard-2">庭院建筑</div>
                    <button class="asset-card" type="button" draggable="true" data-item-type="garden-bench"
                        data-library-category="courtyard" data-library-group="courtyard-2" data-library-name="户外长椅"
                        data-asset-subcategory="courtyard-2"><i>▰</i><span>户外长椅</span><small>1.60 × 0.60m</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="garden-bench-backless"
                        data-library-category="courtyard" data-library-group="courtyard-2" data-library-name="无靠背长凳"
                        data-asset-subcategory="courtyard-2"><i>▬</i><span>无靠背长凳</span><small>1.50 × 0.44m</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="garden-bench-curved"
                        data-library-category="courtyard" data-library-group="courtyard-2" data-library-name="弧形景观长凳"
                        data-asset-subcategory="courtyard-2"><i>⌒</i><span>弧形景观长凳</span><small>1.80 × 0.68m</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="garden-chair"
                        data-library-category="courtyard" data-library-group="courtyard-2" data-library-name="户外扶手椅"
                        data-asset-subcategory="courtyard-2"><i>▱</i><span>户外扶手椅</span><small>0.72 × 0.76m</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="garden-chair-bistro"
                        data-library-category="courtyard" data-library-group="courtyard-2" data-library-name="圆背庭院椅"
                        data-asset-subcategory="courtyard-2"><i>♧</i><span>圆背庭院椅</span><small>0.55 × 0.58m</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="garden-table"
                        data-library-category="courtyard" data-library-group="courtyard-2" data-library-name="户外餐桌"
                        data-asset-subcategory="courtyard-2"><i>▦</i><span>户外餐桌</span><small>1.60 × 0.85m</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="garden-table-round"
                        data-library-category="courtyard" data-library-group="courtyard-2" data-library-name="圆形庭院桌"
                        data-asset-subcategory="courtyard-2"><i>◉</i><span>圆形庭院桌</span><small>1.05 × 1.05m</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="garden-table-picnic"
                        data-library-category="courtyard" data-library-group="courtyard-2" data-library-name="连体野餐桌"
                        data-asset-subcategory="courtyard-2"><i>▦</i><span>连体野餐桌</span><small>1.80 × 1.60m</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="garden-lounger"
                        data-library-category="courtyard" data-library-group="courtyard-2" data-library-name="日光躺椅"
                        data-asset-subcategory="courtyard-2"><i>◩</i><span>日光躺椅</span><small>0.72 × 1.95m</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="garden-outdoor-sofa"
                        data-library-category="courtyard" data-library-group="courtyard-2" data-library-name="户外双人沙发"
                        data-asset-subcategory="courtyard-2"><i>▰</i><span>户外双人沙发</span><small>1.70 × 0.82m</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="garden-outdoor-coffee-table"
                        data-library-category="courtyard" data-library-group="courtyard-2" data-library-name="户外茶几"
                        data-asset-subcategory="courtyard-2"><i>▦</i><span>户外茶几</span><small>0.95 × 0.55m</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="garden-hanging-chair"
                        data-library-category="courtyard" data-library-group="courtyard-2" data-library-name="鸟巢吊椅"
                        data-asset-subcategory="courtyard-2"><i>♧</i><span>鸟巢吊椅</span><small>1.10 × 1.15m</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="garden-hammock"
                        data-library-category="courtyard" data-library-group="courtyard-2" data-library-name="支架吊床"
                        data-asset-subcategory="courtyard-2"><i>∽</i><span>支架吊床</span><small>1.05 × 3.30m</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="garden-swing"
                        data-library-category="courtyard" data-library-group="courtyard-2" data-library-name="庭院秋千"
                        data-asset-subcategory="courtyard-2"><i>♧</i><span>庭院秋千</span><small>2.20 × 1.50m</small></button>
                    <div class="asset-group-heading" data-asset-heading-category="courtyard" data-library-group="courtyard-3">庭院景观</div>
                    <button class="asset-card" type="button" draggable="true" data-item-type="garden-pergola"
                        data-library-category="courtyard" data-library-group="courtyard-3" data-library-name="庭院廊架"
                        data-asset-subcategory="courtyard-3"><i>⌂</i><span>庭院廊架</span><small>3.20 × 3.20m</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="garden-pergola-shade"
                        data-library-category="courtyard" data-library-group="courtyard-3" data-library-name="遮阳布廊架"
                        data-asset-subcategory="courtyard-3"><i>⌂</i><span>遮阳布廊架</span><small>3.20 × 3.20m</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="garden-gazebo"
                        data-library-category="courtyard" data-library-group="courtyard-3" data-library-name="四角凉亭"
                        data-asset-subcategory="courtyard-3"><i>⌂</i><span>四角凉亭</span><small>3.20 × 3.20m</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="garden-gazebo-hex"
                        data-library-category="courtyard" data-library-group="courtyard-3" data-library-name="六角凉亭"
                        data-asset-subcategory="courtyard-3"><i>⬡</i><span>六角凉亭</span><small>3.30 × 3.00m</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="garden-umbrella"
                        data-library-category="courtyard" data-library-group="courtyard-3" data-library-name="遮阳伞"
                        data-asset-subcategory="courtyard-3"><i>☂</i><span>遮阳伞</span><small>2.60 × 2.60m</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="garden-umbrella-square"
                        data-library-category="courtyard" data-library-group="courtyard-3" data-library-name="方形遮阳伞"
                        data-asset-subcategory="courtyard-3"><i>☂</i><span>方形遮阳伞</span><small>2.60 × 2.60m</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="garden-carport"
                        data-library-category="courtyard" data-library-group="courtyard-3" data-library-name="庭院车棚"
                        data-asset-subcategory="courtyard-3"><i>⌂</i><span>庭院车棚</span><small>3.20 × 5.20m</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="garden-arch"
                        data-library-category="courtyard" data-library-group="courtyard-3" data-library-name="花园拱门"
                        data-asset-subcategory="courtyard-3"><i>∩</i><span>花园拱门</span><small>1.65 × 0.55m</small></button>
                    <div class="asset-group-heading" data-asset-heading-category="courtyard" data-library-group="courtyard-4">庭院设施</div>
                    <button class="asset-card" type="button" draggable="true" data-item-type="garden-pond"
                        data-library-category="courtyard" data-library-group="courtyard-4" data-library-name="景观水池"
                        data-asset-subcategory="courtyard-4"><i>◉</i><span>景观水池</span><small>2.60 × 1.70m</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="garden-pond-round"
                        data-library-category="courtyard" data-library-group="courtyard-4" data-library-name="圆形景观池"
                        data-asset-subcategory="courtyard-4"><i>◉</i><span>圆形景观池</span><small>1.80 × 1.80m</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="garden-fountain"
                        data-library-category="courtyard" data-library-group="courtyard-4" data-library-name="庭院喷泉"
                        data-asset-subcategory="courtyard-4"><i>♧</i><span>庭院喷泉</span><small>1.25 × 1.25m</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="garden-fountain-wall"
                        data-library-category="courtyard" data-library-group="courtyard-4" data-library-name="壁泉水景"
                        data-asset-subcategory="courtyard-4"><i>▣</i><span>壁泉水景</span><small>1.10 × 0.60m</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="garden-pool"
                        data-library-category="courtyard" data-library-group="courtyard-4" data-library-name="庭院泳池"
                        data-asset-subcategory="courtyard-4"><i>▱</i><span>庭院泳池</span><small>5.00 × 3.00m</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="garden-rock-water"
                        data-library-category="courtyard" data-library-group="courtyard-4" data-library-name="假山水景"
                        data-asset-subcategory="courtyard-4"><i>◆</i><span>假山水景</span><small>2.10 × 1.60m</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="garden-rocks"
                        data-library-category="courtyard" data-library-group="courtyard-4" data-library-name="景石组合"
                        data-asset-subcategory="courtyard-4"><i>◆</i><span>景石组合</span><small>1.30 × 0.90m</small></button>
                    <div class="asset-group-heading" data-asset-heading-category="courtyard" data-library-group="courtyard-5">庭院附属</div>
                    <button class="asset-card" type="button" draggable="true" data-item-type="garden-gate"
                        data-library-category="courtyard" data-library-group="courtyard-5" data-library-name="庭院门"
                        data-asset-subcategory="courtyard-5"><i>▣</i><span>庭院门</span><small>1.40 × 0.22m</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="garden-gate-solid"
                        data-library-category="courtyard" data-library-group="courtyard-5" data-library-name="双扇实木院门"
                        data-asset-subcategory="courtyard-5"><i>▣</i><span>双扇实木院门</span><small>1.80 × 0.25m</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="garden-gate-arch"
                        data-library-category="courtyard" data-library-group="courtyard-5" data-library-name="拱形铁艺院门"
                        data-asset-subcategory="courtyard-5"><i>∩</i><span>拱形铁艺院门</span><small>1.60 × 0.23m</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="garden-gate-post"
                        data-library-category="courtyard" data-library-group="courtyard-5" data-library-name="独立门柱"
                        data-asset-subcategory="courtyard-5"><i>▯</i><span>独立门柱</span><small>0.46 × 0.46m</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="garden-bollard"
                        data-library-category="courtyard" data-library-group="courtyard-5" data-library-name="草坪灯"
                        data-asset-subcategory="courtyard-5"><i>▯</i><span>草坪灯</span><small>0.20 × 0.20m</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="garden-lantern"
                        data-library-category="courtyard" data-library-group="courtyard-5" data-library-name="庭院灯柱"
                        data-asset-subcategory="courtyard-5"><i>♧</i><span>庭院灯柱</span><small>0.42 × 0.42m</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="garden-barbecue"
                        data-library-category="courtyard" data-library-group="courtyard-5" data-library-name="户外烧烤台"
                        data-asset-subcategory="courtyard-5"><i>▣</i><span>户外烧烤台</span><small>1.25 × 0.60m</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="garden-outdoor-sink"
                        data-library-category="courtyard" data-library-group="courtyard-5" data-library-name="户外水槽台"
                        data-asset-subcategory="courtyard-5"><i>▣</i><span>户外水槽台</span><small>1.30 × 0.60m</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="garden-storage-shed"
                        data-library-category="courtyard" data-library-group="courtyard-5" data-library-name="户外储物屋"
                        data-asset-subcategory="courtyard-5"><i>⌂</i><span>户外储物屋</span><small>1.60 × 1.30m</small></button>
                    <button class="asset-card" type="button" draggable="true" data-item-type="garden-firepit"
                        data-library-category="courtyard" data-library-group="courtyard-5" data-library-name="庭院火盆"
                        data-asset-subcategory="courtyard-5"><i>◉</i><span>庭院火盆</span><small>0.95 × 0.95m</small></button>
                    <!-- 户外摄像头：装在本层檐口 / 外墙，可调安装高度与俯仰，并绑定摄像头实体。 -->
                    <button class="asset-card" type="button" draggable="true" data-item-type="outdoor-camera"
                        data-library-category="courtyard" data-library-group="courtyard-5" data-library-name="户外摄像头"
                        data-asset-subcategory="courtyard-5"><i>◉</i><span>户外摄像头</span><small>0.17 × 0.17m</small></button>
                </div>
            </section>
        </aside>
        <!-- 两块画布预置在最终容器里：boot 的 `layoutWorkspace` 会把它们搬进主/次视图。嵌入舞台同样必须挂载：boot 依赖 #plan-canvas 等 DOM，不能用 v-if 裁掉。 -->
        <div class="editor-main-view"><div class="editor-primary-view"><PlanPanel /></div></div>
        <aside
          ref="detailsPanelEl"
          class="details-panel"
          :class="{ 'is-collapsed': rightPanelClosed }"
          :aria-hidden="rightPanelClosed"
        >
            <!-- 预览卡预置在次视图里：boot 的 `layoutWorkspace` 会把它搬进来，先放好就没有「右栏上半格先是空的、随后 3D 预览才顶上来」的首帧重排。 -->
            <div class="editor-secondary-view"><section class="preview-card panel-surface">
                <!-- 预览标题条：**两段式**（`preview-heading-main` + `preview-heading-actions`）。 -->
                <div class="preview-heading">
                    <div class="preview-heading-main">
                        <h2>3D 实时预览</h2>
                        <!-- 光影切换：标准光影按距离与光束角投光；轻量柔光按光区照亮。柔光范围按 sceneId 与 3D 交互控件共用，所以绘制页改了控件也会跟着变。 -->
                        <div id="drawing-lighting-row" class="preview-lighting-row" hidden>
                            <div class="preview-lighting-switch" role="group" aria-label="3D 预览光影模式">
                                <button type="button" data-drawing-lighting="standard" aria-pressed="true"
                                    title="按距离和光束角投光，可调基础光与阴影">标准光影</button>
                                <button type="button" data-drawing-lighting="region" aria-pressed="false"
                                    title="按光区照亮，可为每盏灯调整柔光范围">轻量柔光</button>
                            </div>
                            <!-- 进阶设置等选项收成一组贴在第一行右侧；风格选择器已移到「导图」前。 -->
                            <div class="preview-lighting-tail">
                                <div class="preview-lighting-options">
                                    <button id="open-material-theme-studio" type="button" aria-haspopup="dialog"
                                        title="材质工作台：自定义墙面、地面、家具与设备外壳材质">材质工作台</button>
                                    <button id="open-base-lighting" type="button" aria-controls="base-light-controls"
                                        title="调节标准光影的基础光与阴影">进阶设置</button>
                                    <button id="open-drawing-light-ranges" type="button" aria-haspopup="dialog"
                                        title="编辑当前楼层的柔光范围" hidden>调整柔光范围</button>
                                </div>
                            </div>
                        </div>
                    </div>
                        <div class="preview-heading-actions">
                            <div class="preview-view-controls">                            <div class="preview-sync-switch" role="group" aria-label="3D 预览同步方式"><button
                                    class="active" type="button" data-preview-sync="live">实时</button><button
                                    type="button" data-preview-sync="manual">手动</button></div> <button
                                id="refresh-preview" class="refresh-preview" type="button" hidden disabled>已更新</button>
                            <div class="preview-floor-switch" role="group" aria-label="3D 楼层显示"><button
                                    class="active" type="button" data-preview-floor="active">当前层</button><button
                                    type="button" data-preview-floor="all">全楼</button></div> <label
                                id="preview-floor-gap-control" class="floor-gap-control" hidden
                                title="等比例叠加开启后，调小间距可继续靠近，允许重叠"><span>层间距</span><input
                                    id="preview-floor-gap" type="number" min="0" max="20" step="0.1" value="3"><i>m</i></label>
                            <!-- 本仓额外：全楼等比例叠加（上游无此控件，默认隐藏，不影响默认视觉）。 -->
                            <label id="preview-floor-uniform-control" class="floor-gap-control"
                                hidden><span>等比例叠加</span><input id="preview-floor-uniform" type="checkbox"><i>各层同视图</i></label>
                            <div class="preview-view-switch" role="group" aria-label="3D 实时预览视角"><button
                                    class="active" type="button" data-camera-view="free">自由</button><button
                                    type="button" data-camera-view="top">顶视</button></div>
                        </div>
                        <!-- 右侧尾部：预览质量状态 + 风格选择器 / 导图 / 相机设置。成组的原因：状态条是**偶发**元素（只在有预览问题时出现），它一旦作为独立 flex 项参与`space-between`/换行，就会把「导图·相机设置」从行尾挤到行中，或在窄宽度下自己独占一行最左端。 -->
                        <div class="preview-heading-tail">
                            <span id="preview-quality-status" class="preview-quality-status" hidden></span>
                            <div class="preview-tools">
                                <select data-floating-menu id="editor-scene-style" aria-label="编辑预览风格">
                                    <optgroup label="内置风格">
                                        <option value="default">深蓝静境</option>
                                        <option value="warm-wood">暖阳原木</option>
                                        <option value="natural-wood">自然木语</option>
                                    </optgroup>
                                    <optgroup id="drawing-material-theme-options" label="我的自定义主题"></optgroup>
                                </select>
                                <div id="drawing-natural-phase-control" hidden>
                                    <hb-choice data-floating-menu id="drawing-natural-phase" aria-label="自然木语时段">
                                        <option value="warm-sunlight">纸上林庭</option>
                                        <option value="warm-dusk">暮林静影</option>
                                    </hb-choice>
                                </div>
                                <button id="open-export" class="open-export"
                                    type="button">导图</button> <button id="preview-camera-toggle"
                                    class="preview-camera-toggle" type="button" aria-controls="preview-camera-panel"
                                    aria-expanded="false">相机设置</button></div>
                        </div>
                    </div>
                </div>
                <div id="preview-3d" class="preview-3d" data-style="night">
                    <!-- 相机设置面板。子控件的 id / data-* 全部沿用，事件仍走全局委托。 -->
                    <section id="preview-camera-panel" class="preview-camera-panel" aria-label="相机设置" hidden>
                        <div class="preview-camera-row">
                            <div class="preview-camera-switch" role="group" aria-label="3D 实时预览投影"><button
                                    class="active" type="button" data-camera-mode="orthographic"
                                    aria-pressed="true">正交</button><button type="button" data-camera-mode="perspective"
                                    aria-pressed="false">透视</button></div> <label class="camera-focal-control"
                                title="仅在透视模式下生效"><span>焦段</span><input id="preview-camera-focal-length"
                                    data-camera-focal-length type="number" min="18" max="120" step="1" value="50"
                                    inputmode="numeric"><i>mm</i></label>
                        </div>
                        <div class="preview-camera-row">
                            <div id="floor-camera-actions" class="fixed-camera-actions" role="group"
                                aria-label="当前楼层视角"> <button id="save-camera-view" type="button"
                                    title="记录当前楼层的角度、缩放和投影方式">保存视角</button> <button id="fixed-camera-view"
                                    type="button" title="恢复当前楼层保存的视角" disabled>恢复视角</button></div>
                            <div id="overview-camera-actions" class="fixed-camera-actions" role="group"
                                aria-label="全楼总览视角" hidden> <button id="save-overview-view" type="button"
                                    title="保存当前全楼角度和投影方式">保存总览</button> <button id="fixed-overview-view"
                                    type="button" title="恢复上次保存的全楼视角" disabled>恢复总览</button></div>
                        </div>
                        <div class="preview-camera-row"> <button type="button" data-camera-rotate-top
                                title="将顶视顺时针旋转 90°" disabled>旋转 90°</button> <button id="reset-camera"
                                type="button">重置视角</button></div>
                    </section>
                    <div id="base-light-controls" class="base-light-controls" hidden>
                        <div class="base-light-controls-header">
                            <span class="base-light-drag-grip" aria-hidden="true"></span>
                            <strong>基础光调节</strong>
                            <span class="base-light-drag-hint">按住拖动</span>
                            <button id="close-base-lighting" type="button">关闭</button>
                        </div>
                        <div class="base-light-controls-body">
                            <section>
                                <h3>整体</h3>
                                <div class="base-light-overview">
                                    <label title="整体曝光"><span class="base-light-caption">曝光</span><input
                                            data-base-light-control="exposure" name="base-light-control-exposure"
                                            type="number" min="0.5" max="2" step="0.05" value="1.05"
                                            aria-label="曝光"></label>
                                    <label title="半球光亮度"><span class="base-light-caption">半球光</span><input
                                            data-base-light-control="hemisphereIntensity"
                                            name="base-light-control-hemisphereIntensity" type="number" min="0" max="3"
                                            step="0.05" value="0.58" aria-label="半球光"></label>
                                    <label title="环境光亮度"><span class="base-light-caption">环境光</span><input
                                            data-base-light-control="ambientIntensity"
                                            name="base-light-control-ambientIntensity" type="number" min="0" max="2"
                                            step="0.05" value="0.16" aria-label="环境光"></label>
                                </div>
                            </section>
                            <section>
                                <h3>灯光与阴影</h3>
                                <div class="base-light-matrix" role="group" aria-label="主光、侧面补光与顶部补光参数">
                                    <div class="base-light-matrix-row base-light-matrix-head" aria-hidden="true">
                                        <span></span><span>强度</span><span>水平角°</span><span>高度角°</span><span>阴影浓度</span>
                                    </div>
                                    <div class="base-light-matrix-row" data-light-row="main">
                                        <span class="base-light-row-label">主光</span>
                                        <label class="base-light-cell" title="主光 · 强度"><input
                                                data-base-light-control="mainIntensity"
                                                name="base-light-control-mainIntensity" type="number" min="0" max="5"
                                                step="0.05" value="2.05" aria-label="主光强度"></label>
                                        <label class="base-light-cell" title="主光 · 水平角"><input
                                                data-base-light-control="mainAzimuth"
                                                name="base-light-control-mainAzimuth" type="number" min="-180" max="180"
                                                step="5" value="139" aria-label="主光水平角"></label>
                                        <label class="base-light-cell" title="主光 · 高度角"><input
                                                data-base-light-control="mainElevation"
                                                name="base-light-control-mainElevation" type="number" min="5" max="89"
                                                step="5" value="55" aria-label="主光高度角"></label>
                                        <label class="base-light-cell" title="主光 · 阴影浓度"><input
                                                data-base-light-control="mainShadowIntensity"
                                                name="base-light-control-mainShadowIntensity" type="number" min="0"
                                                max="1" step="0.05" value="0.18" aria-label="主光阴影浓度"></label>
                                    </div>
                                    <div class="base-light-matrix-row" data-light-row="fill">
                                        <span class="base-light-row-label">侧面补光</span>
                                        <label class="base-light-cell" title="侧面补光 · 强度"><input
                                                data-base-light-control="fillIntensity"
                                                name="base-light-control-fillIntensity" type="number" min="0" max="3"
                                                step="0.05" value="0.16" aria-label="侧面补光强度"></label>
                                        <label class="base-light-cell" title="侧面补光 · 水平角"><input
                                                data-base-light-control="fillAzimuth"
                                                name="base-light-control-fillAzimuth" type="number" min="-180" max="180"
                                                step="5" value="-48" aria-label="侧面补光水平角"></label>
                                        <label class="base-light-cell" title="侧面补光 · 高度角"><input
                                                data-base-light-control="fillElevation"
                                                name="base-light-control-fillElevation" type="number" min="0" max="89"
                                                step="5" value="28" aria-label="侧面补光高度角"></label>
                                        <span class="base-light-cell-empty" aria-hidden="true">—</span>
                                    </div>
                                    <div class="base-light-matrix-row" data-light-row="top">
                                        <span class="base-light-row-label">顶部补光</span>
                                        <label class="base-light-cell" title="顶部补光 · 强度"><input
                                                data-base-light-control="topIntensity"
                                                name="base-light-control-topIntensity" type="number" min="0" max="3"
                                                step="0.05" value="0.12" aria-label="顶部补光强度"></label>
                                        <label class="base-light-cell" title="顶部补光 · 水平角"><input
                                                data-base-light-control="topAzimuth"
                                                name="base-light-control-topAzimuth" type="number" min="-180" max="180"
                                                step="5" value="90" aria-label="顶部补光水平角"></label>
                                        <label class="base-light-cell" title="顶部补光 · 高度角"><input
                                                data-base-light-control="topElevation"
                                                name="base-light-control-topElevation" type="number" min="0" max="89"
                                                step="5" value="86" aria-label="顶部补光高度角"></label>
                                        <span class="base-light-cell-empty" aria-hidden="true">—</span>
                                    </div>
                                </div>
                            </section>
                        </div>
                        <div class="base-light-controls-footer">
                            <div class="base-light-actions"><button id="reset-base-lighting" class="reset-base-lighting"
                                    type="button">恢复默认光照</button><button id="save-base-lighting"
                                    class="save-base-lighting" type="button">保存设置</button></div>
                        </div>
                    </div>
                    <!-- 视图操作提示 HUD（替代标题条里的那行小字提示）。鼠标提示与触控提示靠 `pointer` 媒体特性互斥；顶视时 `free-view-hint` 收起、`top-view-hint` 出现（见 `.preview-card:has([data-camera-view=top]…)` 规则）。 -->
                    <div class="canvas-hud preview-view-hud">
                        <small class="viewport-help"> <span class="mouse-view-hint free-view-hint">左键拖动旋转</span>
                            <span class="mouse-view-hint">右键拖动平移</span> <span class="mouse-view-hint">滚轮缩放</span>
                            <span class="touch-view-hint free-view-hint">单指拖动旋转</span> <span
                                class="touch-view-hint">双指拖动平移</span> <span
                                class="touch-view-hint">双指捏合缩放</span> <span
                                class="top-view-hint">相机设置 → 旋转 90°</span> </small>
                    </div> <canvas id="preview-light-cache" class="preview-light-cache" hidden></canvas><canvas
                        id="preview-render-shield" class="preview-render-shield" hidden></canvas>
                    <div id="webgl-message" class="webgl-message" hidden>当前浏览器无法创建 3D 画面：WebGL 已被禁用。请开启浏览器「使用图形加速」并重启浏览器；仍不行请改用 Chrome / Safari。</div>
                    <div id="model-loading-status" class="model-loading-status" role="status" aria-live="polite" hidden>
                        <span class="model-loading-spinner" aria-hidden="true"></span><span>正在加载模型…</span></div>
                </div>
            </section></div>
            <div class="details-divider"> <button id="details-resizer" class="details-resizer" type="button"
                    role="separator" aria-label="拖动调整画布宽度和 3D 预览高度"></button> </div>
            <section class="inspector-card panel-surface">
                <div class="section-heading">
                    <div><span class="eyebrow">PROPERTIES</span>
                        <h2>属性</h2>
                    </div><span id="scene-counts" class="scene-counts">0 墙 · 0 窗 · 0 门 · 0 栏杆 · 0 物件</span>
                </div>
                <div id="inspector-empty" class="inspector-empty"><span>⌁</span><strong>选择画布中的对象</strong>
                    <p>选中墙体、窗户、门或家具后，可在这里精确调整。</p>
                </div>
                <form id="selection-inspector" class="selection-inspector" hidden>
                    <div class="selection-heading"><strong id="selection-title">未选择</strong><span
                            id="selection-id"></span><span id="light-preview-note" class="light-preview-note"
                            title="推荐色温 3500K">推荐色温 3500K</span><label id="item-light-source-visibility-field"
                            class="light-source-visibility-control" title="按最终出光方向显示，导图不会显示" hidden><input
                                id="item-light-source-visible" type="checkbox"
                                checked><span>显示光效范围</span></label></div>
                    <!-- 模型备注：只对「物件 / 门」显示（灯具与庭院绘制不参与模型选择，见 studio-app 的 syncInspector）。 -->
                    <div id="model-remark-field" class="field-section model-remark-field" hidden>
                        <label for="model-remark"><span>备注 <small>选填 · <span id="model-remark-hint">方便后续3D交互时选择设备</span></small></span><input
                                id="model-remark" maxlength="60" autocomplete="off" placeholder="例如：主卧窗边"
                                aria-describedby="model-remark-hint"></label>
                    </div>
                    <!-- 属性检查器（布局）：平铺 field-section，没有分组标题与折叠。外层 section 只用于「整组字段都隐藏时收起」，由 syncInspectorGroups 驱动。 -->
                    <section class="inspector-group" data-inspector-group="geometry">
                        <div class="inspector-group-body">
                            <div id="wall-fields" class="field-section" hidden> <label>墙长<input id="wall-length"
                                readonly></label>
                        <div class="field-grid"><label>墙高（m）<input id="wall-height" type="number" min="0.01" max="6"
                                    step="0.01"></label><label>厚度（m）<input id="wall-thickness" type="number" min="0.01"
                                    max="3" step="0.01"></label></div>
                        <div class="field-grid wall-opacity-fields"><label>透明度设置<select id="wall-opacity-mode">
                                    <option value="global">跟随通用</option>
                                    <option value="custom">单独设置</option>
                                </select></label><label>透明度（%）<input id="wall-opacity" type="number" min="0" max="100"
                                    step="1"></label></div> <label class="door-type-field"><span>开放端点提醒</span><select
                                id="wall-open-end-mode">
                                <option value="auto">自动判断</option>
                                <option value="allowed">允许开放端点</option>
                            </select></label>
                    </div>
                    <div id="window-fields" class="field-section" hidden>
                        <div class="field-grid"><label>窗宽（m）<input id="window-width" type="number" min="0.3" max="20"
                                    step="0.05"></label><label>窗高（m）<input id="window-height" type="number" min="0.3"
                                    max="20" step="0.05"></label><label>离地（m）<input id="window-sill" type="number"
                                    min="0" max="20" step="0.05"></label><label>墙上位置<input id="window-position"
                                    readonly></label></div>
                        <div class="door-actions"><button id="window-customize" type="button">自定义窗型…</button><button
                                id="window-ordinary" type="button" hidden>使用普通窗户</button></div>
                        <label class="door-type-field"><span>窗框样式</span><select id="window-divider">
                                <option value="with">显示中间分割</option>
                                <option value="without">不显示中间分割</option>
                            </select></label>
                    </div>
                    <div id="door-fields" class="field-section" hidden> <label class="door-type-field">门类型<select
                                id="door-type">
                                <option value="solid">普通平开门</option>
                                <option value="double">双开门</option>
                                <option value="entry">入户门（常闭）</option>
                                <option value="entry-child-mother">入户子母门</option>
                                <option value="glass">玻璃平开门</option>
                                <option value="sliding-glass">玻璃推拉门（常开）</option>
                                <option value="roller-shutter">卷帘门</option>
                                <option value="frame-only">仅门框</option>
                            </select></label>
                        <div class="field-grid"><label>门宽（m）<input id="door-width" type="number" min="0.55" max="20"
                                    step="0.05"></label><label>门高（m）<input id="door-height" type="number" min="1.8"
                                    max="20" step="0.05"></label><label>墙上位置<input id="door-position"
                                    readonly></label></div>
                        <div id="door-opening-field">
                            <div class="field-grid"><label>默认开度（%）<input id="door-default-opening" type="number"
                                        min="0" max="100" step="5" placeholder="沿用门型默认"></label></div>
                            <p>0 为关闭，100 为完全打开；留空沿用门型默认。未绑定开关门检测时按此显示，绑定后跟随检测状态。</p>
                        </div>
                        <div class="door-actions"><button id="door-hinge" type="button">左右换边</button><button
                                id="door-swing" type="button">内外翻转</button></div>
                    </div>
                    <div id="railing-fields" class="field-section" hidden>
                        <div class="field-grid"><label>栏杆宽（m）<input id="railing-width" type="number" min="0.3" max="20"
                                    step="0.05"></label><label>栏杆高（m）<input id="railing-height" type="number" min="0.5"
                                    max="3" step="0.05"></label><label>墙上位置<input id="railing-position"
                                    readonly></label></div>
                            </div>
                        </div>
                    </section>
                    <div id="item-fields" class="field-section" hidden>
                        <!-- 单件灯具的柔光范围内联入口。只有灯具（且未绑定灯组范围）时显示，显隐与文案由 `light-range-editor.ts` 按当前选中件切。 -->
                        <div id="drawing-fixture-lighting" class="drawing-fixture-lighting" hidden>
                            <span id="drawing-fixture-range-status"></span>
                            <button id="edit-drawing-fixture-range" type="button"
                                aria-haspopup="dialog">编辑柔光范围</button>
                        </div>
                        <section class="inspector-group" data-inspector-group="style">
                            <div class="inspector-group-body"> <label id="courtyard-gate-style-field"
                            class="door-type-field" hidden>庭院门款式<select id="courtyard-gate-style">
                                <option value="garden-gate">庭院木栅门</option>
                                <option value="garden-gate-solid">双扇实木院门</option>
                                <option value="garden-gate-arch">拱形铁艺院门</option>
                            </select></label>
                        <fieldset id="fridge-style-fields" class="fridge-style-fields" hidden>
                            <legend>冰箱款式</legend> <label><input type="radio" name="fridge-style" value="standard"
                                    checked><span>原款</span></label> <label><input type="radio"
                                    name="fridge-style" value="double"><span>左右双开门</span></label>
                        </fieldset>
                        <div id="curtain-track-fields" hidden> <label class="door-type-field"><span>窗帘形态</span><select
                                    id="curtain-form">
                                    <option value="standard">普通窗帘</option>
                                    <option value="roller">卷帘</option>
                                </select></label> <label class="door-type-field"
                                id="curtain-track-field"><span>轨道形状</span><select id="curtain-track">
                                    <option value="straight">直线型</option>
                                    <option value="arc">弧形轨</option>
                                    <option value="l">L 型</option>
                                    <option value="u">U 型</option>
                                </select></label>
                            <div id="curtain-arc-fields" hidden>
                                <label>弯曲距离（cm）<input id="curtain-arc-distance" type="number" min="0" step="0.1"></label>
                                <label class="door-type-field"><span>弯曲方向</span><select id="curtain-arc-direction">
                                    <option value="1">向上（局部）</option>
                                    <option value="-1">向下（局部）</option>
                                </select></label>
                                <button type="button" id="curtain-arc-fit">贴合附近弧墙</button>
                            </div>
                            <div id="curtain-bend-fields" hidden>
                                <input type="hidden" id="curtain-bend-edge" value="main" />
                                <div class="curtain-bend-edges" role="group" aria-label="选择要调整的轨道段">
                                    <button type="button" data-curtain-edge="left" aria-pressed="false">左侧返边</button>
                                    <button type="button" data-curtain-edge="main" aria-pressed="true">主边</button>
                                    <button type="button" data-curtain-edge="right" aria-pressed="false">右侧返边</button>
                                </div>
                                <div class="field-grid">
                                    <label>弯曲距离（cm）<input id="curtain-bend-distance" type="number" min="0" step="0.1" /></label>
                                    <label>弯曲方向<select id="curtain-bend-direction">
                                            <option value="1">向外</option>
                                            <option value="-1">向内</option>
                                        </select></label>
                                </div>
                                <button type="button" id="curtain-bend-flat">拉直本段</button>
                                <p id="curtain-bend-hint" class="inspector-note"></p>
                            </div> <label id="curtain-corner-field" class="door-type-field"
                                hidden><span>转角位置</span><select id="curtain-corner">
                                    <option value="left">主边左侧</option>
                                    <option value="right">主边右侧</option>
                                </select></label>
                            <div class="field-grid"> <label id="curtain-left-length-field" hidden>左侧长度（m）<input
                                        id="curtain-left-length" type="number" min="0.2" max="7.8" step="0.05"></label>
                                <label id="curtain-right-length-field" hidden>右侧长度（m）<input id="curtain-right-length"
                                        type="number" min="0.2" max="7.8" step="0.05"></label> <label
                                    id="curtain-meet-field">合拢位置（%）<input id="curtain-meet" type="number" min="5"
                                        max="95" step="1" title="从轨道左端沿轨道计算，50%为总长度的一半"></label> <label>预览打开（%）<input
                                        id="curtain-preview" type="number" min="0" max="100" step="5"
                                        title="0为关闭，100为全开；仅调整模型预览，不控制设备"></label> </div> <label
                                class="door-type-field"><span>帘布类型</span><select id="curtain-fabric">
                                    <option value="cloth">布帘</option>
                                    <option value="sheer">纱帘</option>
                                </select></label>
                            <p class="inspector-note">预览打开：0% 为关闭，100% 为完全收拢。主边长度在下方调整，旋转可改变开口朝向；合拢位置沿整条轨道计算。</p>
                        </div> <label id="curtain-position-field" class="door-type-field"
                            hidden><span>收拢方式</span><select id="curtain-position">
                                <option value="left">向左侧收拢</option>
                                <option value="right">向右侧收拢</option>
                                <option value="split">中开（向两侧收拢）</option>
                            </select></label> <label id="round-table-turntable-field" class="door-type-field"
                            hidden><span>中心转盘</span><select id="round-table-turntable">
                                <option value="without">不带转盘</option>
                                <option value="with">带转盘</option>
                            </select></label> <label id="sofa-chaise-side-field" class="door-type-field"
                            hidden><span>贵妃位（面向沙发）</span><select id="sofa-chaise-side">
                                <option value="right">右侧</option>
                                <option value="left">左侧</option>
                            </select></label> <label id="stair-direction-field" class="door-type-field"
                            hidden><span>楼梯方向</span><select id="stair-direction">
                                <option value="right">向右上行</option>
                                <option value="left">向左上行</option>
                            </select></label> <label id="pipeline-dispenser-style-field" class="door-type-field"
                            hidden><span>外观款式</span><select id="pipeline-dispenser-style">
                                <option value="original">原款</option>
                                <option value="rectangular">矩形双出水</option>
                            </select></label> <label id="vacuum-dock-style-field" class="door-type-field"
                            hidden><span>基站款式</span><select id="vacuum-dock-style">
                                <option value="standard">标准</option>
                                <option value="slim">超薄</option>
                            </select></label> <label id="fountain-pad-field" class="door-type-field"
                            hidden><span>饮水托垫</span><select id="fountain-pad">
                                <option value="off">无托垫</option>
                                <option value="on">带托垫</option>
                            </select></label>
                        <div id="solar-fields" class="field-grid" hidden>
                            <label>横向数量<input id="solarColumns" type="number" min="1" max="12" step="1"></label>
                            <label>纵向数量<input id="solarRows" type="number" min="1" max="6" step="1"></label>
                            <label>倾角（°）<input id="solarTilt" type="number" min="0" max="85" step="1"></label>
                            <label>支架前高（m）<input id="solarBase" type="number" min=".1" max="2" step=".05"></label>
                            <label>面板颜色<select id="solarFinish">
                                <option value="blue">深蓝</option>
                                <option value="black">黑色</option>
                            </select></label>
                        </div> <label id="tv-mount-style-field" class="door-type-field"
                            hidden><span>安装方式</span><select id="tv-mount-style">
                                <option value="standard">壁挂电视</option>
                                <option value="tabletop">桌面底座</option>
                                <option value="mobile">移动支架</option>
                                <option value="floor-stand">四脚落地支架</option>
                            </select></label>
                        <label id="smart-display-mount-field" class="door-type-field" hidden><span>安装方式</span><select id="smart-display-mount"><option value="tabletop">桌面放置</option><option value="wall">墙面安装</option></select></label> <label id="storage-section-field" class="door-type-field"
                            hidden><span>柜门结构</span><select id="storage-section">
                                <option value="full">整门</option>
                                <option value="two-section">上下两节（下小上大）</option>
                            </select></label> <label id="mural-style-field" class="door-type-field" hidden><span>画作风格</span><select
                                id="mural-style">
                                <option value="bauhaus">包豪斯</option>
                                <option value="colorfield">色域</option>
                                <option value="linework">线条</option>
                                <option value="blocks">色块</option>
                                <option value="ink">水墨</option>
                                <option value="terrazzo">水磨石</option>
                            </select></label> <label id="featurewall-style-field" class="door-type-field"
                            hidden><span>饰面材质</span><select id="featurewall-style">
                                <option value="marble">大理石</option>
                                <option value="wood">木饰面</option>
                                <option value="slat">木格栅</option>
                                <option value="stone">石材</option>
                                <option value="concrete">清水混凝土</option>
                                <option value="fabric">织物</option>
                                <option value="metal">金属</option>
                            </select></label> <label id="pillar-shape-field" class="door-type-field"
                            hidden><span>形状</span><select id="pillar-shape">
                                <option value="square">方形</option>
                                <option value="round">圆形</option>
                                <option value="semicircle">半圆形</option>
                                <option value="quarter">1/4 圆形</option>
                                <option value="quarterinner">1/4 圆形（内弧）</option>
                            </select></label> <label id="pillar-axis-field" class="door-type-field"
                            hidden><span>布置方向</span><select id="pillar-axis">
                                <option value="vertical">垂直（站立）</option>
                                <option value="horizontal">水平（躺放）</option>
                            </select></label> <label id="strip-axis-field" class="door-type-field"
                            title="切换安装方式会按本层层高给出建议离地高度" hidden><span>安装方式</span><select id="strip-mount">
                                <option value="ceiling-down">吸顶朝下</option>
                                <option value="cove-up">灯槽朝上（反光）</option>
                                <option value="wall-wash">洗墙（侧向）</option>
                                <option value="under-cabinet">柜底朝下</option>
                                <option value="vertical">竖装</option>
                                <option value="custom">自定义角度</option>
                            </select></label>
                            </div>
                        </section>
                        <section class="inspector-group" data-inspector-group="mount">
                            <div class="inspector-group-body">
                        <div id="airer-model-fields" class="field-grid" hidden><label>结构款式<select id="airer-style"><option value="double">电动晾衣架（双杆剪叉）</option><option value="single">电动单杆晾衣架（吊线）</option></select></label><label>最大伸展距离（m）<input
                                    id="airer-extension" type="number" min="0.3" max="2.4" step="0.05" value="1.2"
                                    title="从顶部安装面到晾杆；会限制在地面以上"></label><label>预览升降（%）<input id="airer-preview"
                                    type="number" min="0" max="100" step="5" value="55"
                                    title="100为最高，0为最低；不控制设备"></label></div>
                        <div id="fan-model-fields" class="field-grid" hidden><label>整体大小（%）<input id="fan-model-scale"
                                    type="number" min="60" max="160" step="5" value="100"></label><label>调杆高度（整机
                                m）<input id="fan-model-height" type="number" min="0.65" max="1.8" step="0.05"
                                    value="1.23"></label></div>
                            </div>
                        </section>
                        <section class="inspector-group" data-inspector-group="text">
                            <div class="inspector-group-body">
                                <div id="label-text-fields" class="label-text-fields" hidden><label>中文标题<input
                                            id="label-title" maxlength="24"
                                            autocomplete="off"></label><label>中文字间距（%）<input id="label-title-spacing"
                                            type="number" min="0" max="180" step="5"></label><label>英文标题<input
                                            id="label-subtitle" maxlength="36"
                                            autocomplete="off"></label><label>英文字间距（%）<input id="label-subtitle-spacing"
                                            type="number" min="0" max="60" step="2"></label><label>底线长度（%）<input
                                            id="label-line-length" type="number" min="30" max="100"
                                            step="5"></label><label class="label-color-field">铭牌颜色<input
                                            id="label-color" type="color" value="#e8eef6"
                                            title="字幕、箭头与底线的基准色；底线会自动跟随取半透明"></label></div>
                            </div>
                        </section>
                        <section class="inspector-group" data-inspector-group="light">
                            <div class="inspector-group-body">
                                <div id="light-fields" class="light-fields" hidden><label>所属灯组<select
                                            id="light-group"></select></label>
                                    <div class="field-grid">
                                        <div class="light-batch-control">
                                            <div><label for="light-temperature">色温（K）</label><button
                                                    class="light-apply-button" type="button"
                                                    data-apply-light-property="lightTemperature">应用到所有</button>
                                            </div><input id="light-temperature" type="number" min="2200" max="6500"
                                                step="100">
                                        </div>
                                        <div class="light-batch-control">
                                            <div><label for="light-brightness">亮度（%）</label><button
                                                    class="light-apply-button" type="button"
                                                    data-apply-light-property="lightBrightness">应用到所有</button>
                                            </div><input id="light-brightness" type="number" min="0" max="100"
                                                step="5">
                                        </div>
                                        <div class="light-batch-control">
                                            <div><label for="light-range">照射范围（m）</label><button
                                                    class="light-apply-button" type="button"
                                                    data-apply-light-property="lightRange">应用到所有</button></div>
                                            <input id="light-range" type="number" min="0.5" max="10" step="0.1">
                                        </div>
                                        <div class="light-batch-control">
                                            <div><label for="light-angle">光束角（°）</label><button
                                                    class="light-apply-button" type="button"
                                                    data-apply-light-property="lightAngle">应用到所有</button></div>
                                            <input id="light-angle" type="number" min="15" max="150" step="5">
                                        </div>
                                    </div>
                                </div>
                            </div>
                        </section>
                        <section class="inspector-group" data-inspector-group="pose">
                            <div class="inspector-group-body">
                                <div class="field-grid"><label>X（m）<input id="item-x" type="number"
                                    step="0.05"></label><label>Y（m）<input id="item-y" type="number"
                                    step="0.05"></label><label><span id="item-width-label">宽（m）</span><input
                                    id="item-width" type="number" min="0.1" max="8" step="0.05"></label><label
                                id="item-height-field"><span id="item-height-label">高（m）</span><input id="item-height"
                                    type="number" min="0.05" max="6"
                                    step="0.05"></label><label><span id="item-depth-label">深（m）</span><input
                                    id="item-depth" type="number" min="0.1" max="8" step="0.05"></label>
                            <div id="shoe-cabinet-actions" class="shoe-cabinet-actions" hidden><button
                                    id="shoe-cabinet-mirror" type="button" aria-pressed="false">左右对调</button></div>
                        </div>
                        <div class="field-grid item-transform-fields">
                            <div id="item-elevation-field" class="light-batch-control">
                                <div><label for="item-elevation"><span id="item-elevation-label">底部离地</span>（m）</label><button class="light-apply-button"
                                        type="button" data-apply-light-property="elevation">应用到所有</button></div><input
                                    id="item-elevation" type="number" min="0" max="6" step="0.05">
                            </div><label id="item-rotation-field"><span id="item-rotation-label">旋转角度（°）</span><input
                                    id="item-rotation" aria-describedby="item-rotation-note" type="number" min="-360"
                                    max="360" step="1"></label>
                            <div id="item-strip-orientation-heading" class="strip-orientation-heading" hidden><strong>3D
                                    安装与出光</strong><small>角度与上方发光尺寸独立调整</small></div><label
                                id="item-vertical-rotation-field" title="灯带以自身中心调整横向、竖向或任意斜向；其他灯具保持原有出光角度" hidden><span
                                    id="item-vertical-rotation-label">出光角度（°）</span><input id="item-vertical-rotation"
                                    type="number" min="-90" max="90" step="1" value="0"></label><label
                                id="item-strip-roll-field" title="灯带围绕自身长度轴调整照射方向，支持完整 360°" hidden><span
                                    id="item-strip-roll-label">出光方向（°）</span><input id="item-strip-roll" type="number"
                                    min="0" max="360" step="1" value="0"></label>
                        </div>
                        <div id="item-base-options" hidden>
                          <label id="item-follow-floor-field"><input id="item-follow-floor" type="checkbox"><span id="item-follow-text">跟随地面</span></label>
                          <button id="item-match-rise" type="button" hidden>匹配地面高差</button>
                        </div>
                        <p id="item-height-explanation" class="item-height-explanation"></p>
                        <button id="item-place-surface" type="button">贴合台面</button>
                        <p id="item-rotation-note" class="item-height-explanation" hidden>
                            朝向跟随所附着围挡。移离围挡后可自由旋转。</p>
                        <div id="item-rotation-actions" class="rotation-actions"><button type="button"
                                data-rotate="-15">−15°</button><button type="button"
                                data-rotate="-90">−90°</button><button type="button"
                                data-rotate="90">＋90°</button><button type="button" data-rotate="15">＋15°</button></div>
                            </div>
                        </section>
                    </div>
                    <section class="inspector-group" data-inspector-group="material">
                        <div class="inspector-group-body">
                            <!-- 这一组在 #item-fields 之外：门（户型洞口）是程序化几何、没有 GLB 槽位，但它同样要有「材质属性」（门框 / 门扇 / 玻璃 / 五金 / 卷帘…）。组内是否有可见字段由 studio-app 决定，空组会被 syncInspectorGroups 整组隐藏。 -->
                            <fieldset id="material-fields" class="material-fields" hidden>
                                <legend>材质属性</legend>
                                <!-- 材质风格：档位随模型类型变化（沙发是布艺 / 皮革组、柜类是木作组、门是一组门…），色卡条由 studio-app 按模型类型重建，不写死在标记里。 -->
                                <div id="material-style-field" class="material-style-field" hidden>
                                    <div class="material-style-heading"><span>材质风格</span><button
                                            id="material-style-delete" class="material-style-delete" type="button"
                                            hidden title="删除这个自定义预设">删除预设</button></div>
                                    <div id="material-style-strip" class="material-style-strip" role="radiogroup"
                                        aria-label="材质风格"></div>
                                </div>
                                <p id="material-summary" class="material-summary">—</p>
                                <div id="material-slot-groups" class="material-slot-groups" hidden></div>
                                <div id="material-slot-list" class="material-slot-list"></div>
                                <div class="material-actions"><button id="material-apply-same" type="button"
                                        title="把当前档位与逐槽改动复制给同模型的其它物件">应用到同类</button><button
                                        id="material-save-preset" type="button"
                                        title="把当前配色与表面参数存成个人预设，跨项目复用">存为我的预设</button><button
                                        id="material-reset-all" type="button">全部跟随主题</button></div>
                                <details class="material-help"><summary>材质属性怎么用</summary>
                                    <p class="inspector-note">先选「材质风格」预设（一次换掉这个物件的整套材质），再按槽位微调：色块可点开取色器，也可以直接改十六进制值；粗糙 / 金属度用右侧滑块单独调。改动只影响当前这个物件，「全部跟随主题」可整体复位。门的材质按「门框 / 门扇 / 玻璃 / 五金」等部件分开调，选中时画面会带一层选中高亮色，点空白处取消选中即可看到实际颜色。</p>
                                </details>
                            </fieldset>
                        </div>
                    </section>
                    <!-- 地面分区：选中一块地面后换铺面 / 调深浅 / 切分。整组隐藏（`hidden`）由绘制页在「地面分割」工具下按选区显隐，因此这里的标记必须始终存在（boot 依赖固定 id 绑定元素）。 -->
                    <section id="floor-region-inspector" class="inspector-section floor-region-inspector" hidden
                        aria-labelledby="floor-region-title">
                        <header class="selection-heading">
                            <strong id="floor-region-title">地面分区</strong>
                        </header>
                        <p id="floor-region-instruction" data-floor-region-instruction aria-live="polite"></p>
                        <div data-floor-region-actions hidden>
                            <div class="floor-region-surface">
                                <div class="floor-region-finishes" role="group" aria-label="地面铺面">
                                    <button type="button" data-floor-finish="theme" aria-pressed="true">跟随主题</button>
                                    <button type="button" data-floor-finish="wood" aria-pressed="false" title="木地板">木地板</button>
                                    <button type="button" data-floor-finish="tile" aria-pressed="false" title="瓷砖">瓷砖</button>
                                </div>
                                <div class="floor-region-tone" data-floor-tone-fields hidden>
                                    <label for="floor-tone-input">深浅</label>
                                    <input id="floor-tone-input" type="number" value="0" step="1" min="-20" max="20"
                                        aria-describedby="floor-region-instruction">
                                    <button type="button" data-floor-tone-reset aria-label="恢复默认" title="恢复默认">默认</button>
                                </div>
                                <div class="floor-region-tone floor-region-level">
                                    <label for="floor-level-input">高差（米）</label>
                                    <input id="floor-level-input" type="number" value="0" step="0.01" min="-3" max="3"
                                        aria-describedby="floor-level-hint">
                                    <button type="button" data-floor-level-reset aria-label="归零" title="归零">归零</button>
                                </div>
                                <p id="floor-level-hint" class="floor-region-level-hint" data-floor-level-hint>高差正值上抬，负值下沉。归零保留铺面。</p>
                            </div>
                            <div class="floor-region-controls">
                                <button type="button" data-floor-region-cut @click="startFloorRegionSplit">画分割线</button>
                                <button type="button" data-floor-segment="line" @click="setFloorSegment('line')">直线</button>
                                <button type="button" data-floor-segment="arc" @click="setFloorSegment('arc')">弧线</button>
                                <button type="button" data-floor-region-cancel @click="cancelFloorRegionSplit">取消画线</button>
                                <button type="button" data-floor-region-remove>移除分区</button>
                            </div>
                        </div>
                        <!-- 地暖盘管显示：跟着**楼层**走，不受当前选中哪一块影响，所以放在 `data-floor-region-actions` 之外（未选中分区时也能改）。勾上后按分区自动铺蛇形盘管；没有分区时不显示。 -->
                        <label class="floor-region-underfloor">
                            <input type="checkbox" id="floor-underfloor-heating"> 显示本层地暖盘管
                        </label>
                    </section>
                </form>
            </section>
        </aside>
    </main>
    <StudioDialogs />
    <Overlays />
  </div>
</template>
