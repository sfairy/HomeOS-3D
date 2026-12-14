#!/usr/bin/env node
/**
 * 几何与层叠审计：把「构建通过、页面也能开，但在某个尺寸 / 缩放态 / 加载顺序下会坏」
 * 的布局缺陷找出来。
 *
 * 与另外三个审计器的分工：
 * - `style-audit`：令牌化、`!important`、硬编码色、布局属性动画；
 * - `layout-audit`：a11y（弹窗焦点陷阱、可访问名、`v-for` key）；
 * - `perf-audit`：`deep: true` 侦听、bundle、图表 setOption；
 * - **本文件**：几何（视口单位 vs 画布单位、flex 最小尺寸）、层叠（`fixed` 落在包含块里、
 *   `contain: paint` 裁切浮层）、跨文件冲突（同一选择器 / 同一令牌的多源定义）、
 *   以及**样式表加载顺序契约**。这四类都不会让 `vue-tsc` 或构建失败。
 *
 * 用法：
 *   node ops/checks/frontend/geometry-audit.mjs            # 只报告
 *   node ops/checks/frontend/geometry-audit.mjs --check    # P0/P1 即失败
 *   node ops/checks/frontend/geometry-audit.mjs --json     # 机器可读摘要
 *
 * 判定口径（每条规则都在实现处写明了为什么这样判）：
 * - 只报能由源码直接证明的条目；「也许有问题」一律进 P2 并在 message 里写清需要什么证据；
 * - 页面级全屏层（屏保 / 地震告警 / auth 场景 / 独立展示页）不在缩放壳层内，按路径豁免；
 * - 死类判据与 `docs/analysis/optimization-2026-12/prune_dead_css.mjs` 完全一致
 *   （纯 class 选择器 + 全仓语料检索 + 非过渡类 + 非动态族前缀 + 定义 `--*` 变量则保留），
 *   避免两套口径给出不同答案。
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import postcss from 'postcss'
import {
  ROOT,
  collectAuditFiles,
  finish,
  isGeneratedSceneCopy,
  parseVueStyles,
  parseVueTemplate,
  splitCssRules,
  stripCssComments,
  walk,
} from './audit-lib.mjs'

/** @type {import('./audit-lib.mjs').Issue[]} */
const issues = []

/** 模块级源码索引（语料 + 组件别名），首次用到时构建；必须在下面的规则调用之前声明。 */
let sourceIndex = null

/** `PAGE_ASSETS` 的静态样式表分包表（懒解析，缓存）。同样必须先于规则调用声明。 */
let staticBundleCache = null

/**
 * 组件图相关缓存。规则函数在文件后段定义，但**调用**在文件前段（约第 100 行），
 * 所以必须声明在这里 —— 否则取值时撞进 TDZ。
 *
 * 组件树按 root 分池：`homeos/frontend/src/App.vue` 与 `homeos-store/frontend/src/App.vue`
 * 同名但模板不同，混在一个表里会互相覆盖。
 */
const componentTreeCache = new Map()

/**
 * 纯状态类：`is-open` / `active` / `selected` 这类名字描述的是**同一元素的某个状态**，
 * 单独拿出来无法定位元素。真实例子：某条 `.xxx.is-open { transform }` 会让 `is-open`
 * 进索引，于是任何「祖先带 is-open 的 fixed 浮层」都被误判成命中包含块。
 */
const STATE_CLASS =
  /^(?:is|has|js)-|^(?:active|open|opened|closed|selected|disabled|enabled|visible|hidden|collapsed|expanded|dragging|dragged|hover|hovered|focus|focused|current|on|off|loading|busy|empty)$/

/** root → class 索引。 */
const containedClassIndexCache = new Map()

/** 已核验为「坐标正确」的 fixed 条目（写进报告 meta，不算问题）。 */
const verifiedLog = []

/** `.css` 文件名 → 直接 import 它的 `.vue` 清单。 */
const cssImportersCache = new Map()

/** 有意保留的「无引用」类：每条必须给出为什么不能按静态判据删（同样要先于规则调用声明）。 */
const KEEP_DEAD_CLASSES = new Map([
  ['hos-visually-hidden', '无障碍工具类：外部嵌入页与后续组件会直接写这个类名，不在本仓模板里出现属预期'],
  ['hos-tap-target', '触控命中尺寸工具类：同上，供组件按需套用，不是某个模板的私有类'],
])

/**
 * 已由 JS 换算坐标系、因此保留 `position: fixed` 的选择器。
 *
 * 每条都必须写清「谁在哪一层做了换算」—— 不能只写「已知」。这一种是同一个机制：
 * `fixedContainingBlockOrigin()`（`kernel/ui/popup/position-dropdown.ts`）把视口坐标
 * 折算到包含块坐标系后再写 `left/top`，所以 `fixed` 本身是对的。
 */
const FIXED_HANDLED_BY_JS = new Map([
  [
    '.plan2-range-editor .custom-select-menu',
    ' light-range-editor.ts#positionSelectMenu 与 select-controls.ts#positionMenu 都会经 fixedContainingBlockOrigin 换算',
  ],
  [
    '.custom-select-menu',
    ' select-controls.ts#positionMenu 经 fixedContainingBlockOrigin 换算（light-range-editor.ts#positionSelectMenu 同）',
  ],
  [
    '.i3d-editor .custom-select-menu, .i3d-select .custom-select-menu',
    ' 由 select-controls.ts#positionMenu 经 fixedContainingBlockOrigin 换算（菜单装饰器唯一创建方）',
  ],
  ['.device-row-menu', ' DeviceRow.vue#openMenu 用 viewportPointToPopupAnchor + getTeleportContainerSize 换算'],
  ['.device-row-menu-overlay', ' 同上，遮罩与菜单同一套画布坐标'],
  [
    '.tab-bar__more-portal',
    ' 顶栏占满画布顶部，包含块原点与画布原点重合；且 MainLayout 用 viewportPointToPopupAnchor 换算坐标',
  ],
])

/**
 * 已人工核验为安全的 fixed 选择器（不依赖 JS 换算坐标）。
 *
 * 只有三种成立情形，且每条都要写明证据来源：
 * 1. 顶层元素：原生 `<dialog>` 经 `showModal()` 或 `popover` 打开，fixed 相对视口；
 * 2. 挂到 `document.body` / 独立 HTML 壳：不在缩放画布（`.app-shell`）内，也没有
 *    transform / contain 祖先；
 * 3. `inset: 0` 铺满包含块的画布级遮罩：包含块就是 `.app-shell` 画布，子元素居中等，
 *    不把 viewport 坐标写进 left/top。
 *
 * 键与 `FIXED_HANDLED_BY_JS` 一样用 `normalizeSelector()` 后的完整选择器；选择器或
 * DOM 层次变更而未同步本表时会重新报出来，避免静默漏掉新引入的缺陷。
 */
const FIXED_VERIFIED_SAFE = new Map([
  ['dialog:modal', '原生模态 dialog 由 showModal() 提升到顶层，fixed 以视口为包含块'],
  ['.studio-loading', '首屏加载遮罩，模板在 index.html <body> 直接子级（缩放壳之外）'],
  ['.light-row-drag-ghost', 'drag-and-drop.ts#createDragGhost 挂到 document.body，坐标按指针视口位置计算'],
  [
    '.light-group-context-menu',
    '右键菜单在 StudioView 根级 / document.body；装饰库菜单已由 decoration-library.ts 挪到 body，避开 .library-panel 的 transform',
  ],
  ['.base-light-controls', 'app-boot.ts / lighting.ts 将其挪到 document.body（或顶层导出 dialog），按视口坐标夹取位置'],
  ['.scale-dialog', '原生 dialog，经 showModal() 进入顶层；studio 顶层路由也没有缩放壳'],
  ['.export-dialog', '原生 dialog，经 showModal() 进入顶层；studio 顶层路由也没有缩放壳'],
  ['.toast', 'creator/Overlays 根级元素，studio 顶层路由无 transform/contain 祖先'],
  ['.overlap-items', 'overlap-and-preview.ts#installOverlapAndPreview 将 #overlap-items 挪到 document.body'],
  ['.studio-asset-preview', 'overlap-and-preview.ts#installOverlapAndPreview 将 #asset-preview 挪到 document.body'],
  [
    '.studio-select-menu.studio-select-floating-menu',
    'widgets.ts#enhanceStudioSelect 将带 data-floating-menu 的菜单 append 到 document.body',
  ],
  [
    '.studio-select-floating-menu',
    'widgets.ts#enhanceStudioSelect 将带 data-floating-menu 的菜单 append 到 document.body',
  ],
  ['.apple-install-trigger', 'apple-install-guide.ts 挂到 document.body'],
  ['.apple-install-dialog', 'apple-install-guide.ts 挂到 document.body 的顶层 dialog'],
  ['#display-splash', 'display.html 首屏遮罩，独立展示页不在缩放壳内'],
  ['#display-connection-status', 'display 展示页为顶层路由（无 .app-shell），fixed 相对视口'],
  [
    'html.ipad-pwa-display, html.ipad-pwa-display body',
    '选择器目标就是 html/body 根元素（iPad PWA 锁定整页），包含块即视口',
  ],
  [
    '.hb-line-chart-tooltip',
    'sync-family.ts 按 tooltipScale 与包含块（body / dialog layer）换算 left/top，均落在视口或对应坐标系',
  ],
  ['.hb-electric-bed-select-menu', 'popover=auto 提升到顶层，位置由 positionScaledPopupMenu 做缩放换算'],
  ['.hb-related-select-menu', 'popover=auto 提升到顶层，left/top 按视口坐标写入'],
  ['.hb-climate-select-menu', 'popover=auto 提升到顶层，位置由 positionScaledPopupMenu 做缩放换算'],
  ['#homeos-boot-overlay', 'index.html 启动遮罩，body 根级、应用挂载前显示（缩放壳之外）'],
  [
    '.app-chrome-toast-host :deep(.notification-container)',
    'App.vue 根级 toast 宿主，位于 router-view/.app-shell 之外，fixed 相对视口',
  ],
  ['.hos-modal-root', '全屏模态根：inset:0 铺满其包含块（壳内即画布、无壳时视口），内部 flex 居中，不写视口坐标'],
  ['.settings-modal-overlay', '设置页全屏遮罩：inset:0 覆盖缩放画布（画布单位），内部 flex 居中，不写视口坐标'],
  [
    '.scale-dialog, .settings-dialog.delete-dialog, .settings-dialog.recovery-dialog, .settings-dialog.error-dialog, .hos-modal-native-dialog, .settings-dialog.i3d-unsaved-dialog',
    '原生模态 dialog 经 showModal() 进入顶层，fixed 相对视口',
  ],
  ['.i3d-extra-gesture-hint', 'climate.ts 将拖拽提示挂到 doc.body，left/top 按 clientX/clientY 与拖拽缩放比换算'],
  ['.i3d-extra-sort-ghost', 'climate.ts 将排序影子挂到 doc.body，left/top 按 clientX/clientY 与拖拽缩放比换算'],
  [
    '.i3d-extra-select-menu',
    'popover=auto/manual 提升到顶层；climate.ts 在无 showPopover 时移到 doc.body，位置按锚点矩形与缩放换算',
  ],
  [
    'dialog.hb-interaction3d-runtime.is-borrowed-editor',
    '编辑器页挂载的 <dialog open> 位于顶层路由 /studio/editor；预览入口经 showModal() 进顶层',
  ],
  [
    '.i3d-alarm-overlay',
    'screen 模式由 runtime.ts 挂到 document.body；preview 模式 runtime.css 覆写为 position:absolute 相对舞台宿主',
  ],
  ['.interaction3d-stage .i3d-speaker-media-dialog', 'speaker.ts 经 mediaDialog.showModal() 打开，顶层定位'],
  [
    '.feature-picker.is-open .feature-picker__pop',
    'FeaturePicker.vue 带 popover=manual，打开时进顶层，位置由 placePopover 计算',
  ],
  ['.menu.is-open .menu__pop', 'RowMenu.vue 带 popover=manual，打开时进顶层，位置由 placePopover 计算'],
  ['#admin-login', '门店后台整页壳；门店端无缩放壳（无 ScaledViewport / transform 祖先）'],
  ['#admin-toast', '门店后台轻提示；门店端无缩放壳，fixed 相对视口'],
  ['.hb-boot-shell', 'index.html 启动占位壳，body 根级、Vue 挂载前（门店端无缩放壳）'],
  [
    '.hb-confirm-dialog.is-fallback',
    '无 <dialog> showModal 时的 fixed 兜底；挂载在门店 App 根级，门店端无 transform/contain 祖先',
  ],
  ['.hb-page-shell', '门店前台整页壳；门店端无缩放壳，fixed 相对视口'],
  ['.hb-auth-stage', '门店认证整页场景壳；认证路由也不在主壳缩放区内'],
  ['.hb-toast', 'store App.vue 根级 toast；门店端无缩放壳，fixed 相对视口'],
  [
    '.component-context-menu',
    'EditorView 根级 <Overlays /> 浮层；/studio/editor 为顶层路由，无 transform/contain 祖先',
  ],
  ['.global-color-picker', 'EditorView 根级 <Overlays /> 浮层；顶层路由无 transform/contain 祖先'],
  [
    '#image-entity-menu, #weather-entity-menu, #line-chart-entity-menu, #ibe-entity-menu, #image-asset-menu, #ibe-asset-menu, #ibe-icon-menu, #icon-button-entity-menu, #vacuum-map-entity-menu, #camera-entity-menu, #air-conditioner-entity-menu, #title-button-entity-menu, #light-statistics-entity-menu, #light-statistics-action-entity-menu, #navigation-entity-menu, #icon-button-icon-menu, #title-button-icon-menu, #light-statistics-icon-menu, #navigation-icon-menu',
    '编辑器 LayoutInspectors 内下拉菜单，按视口坐标定位；编辑器面板无 transform/contain 祖先',
  ],
  ['.image-asset-large-preview', 'EditorView 根级 <Overlays /> 浮层；顶层路由无 transform/contain 祖先'],
  ['.editor-paged-picker-dialog', '原生 dialog，append body 且经 showModal() 进入顶层'],
  ['.editor-icon-name-tooltip', 'icons.ts 挂到打开中的 <dialog>（顶层），left/top 按视口矩形计算'],
  ['.popup-related-entity-dialog', '原生 dialog，append body 且经 showModal() 进入顶层'],
  ['.settings-dialog', '原生模态 dialog（各处经 showModal() 打开），顶层定位'],
  ['.floorplan-auto-diagram-complete-overlay', 'navigation-preview.ts 挂到 document.body'],
  ['.floorplan-auto-lighting-panel', 'EditorView 根级 <Overlays /> 浮层；顶层路由无 transform/contain 祖先'],
  ['.popup-list-context-menu', 'EditorView 左侧面板内 fixed 菜单；编辑器面板无 transform/contain 祖先，按视口坐标定位'],
  ['.component-popup-entity-menu', '编辑器属性面板内下拉菜单；面板无 transform/contain 祖先'],
  ['.binding-repair-dialog', 'binding-repair.ts 挂到 document.body'],
])

const files = collectAuditFiles()

/**
 * 所有「样式来源」：独立 `.css` 文件 + `.vue` 的内联 `<style>` 块。
 * `<style src="...">` 的内容在同一轮里由被引用的 `.css` 自己贡献，这里跳过避免重复计数。
 */
const styleSources = []
for (const entry of files) {
  if (entry.rel.endsWith('.css')) {
    let raw
    try {
      raw = readFileSync(entry.file, 'utf8')
    } catch {
      continue
    }
    styleSources.push({ rel: entry.rel, root: entry.root, css: stripCssComments(raw), lineBase: 1 })
  } else if (entry.rel.endsWith('.vue')) {
    for (const style of parseVueStyles(entry.file)) {
      if (style.src || !style.content.trim()) continue
      styleSources.push({
        rel: entry.rel,
        root: entry.root,
        css: stripCssComments(style.content),
        lineBase: style.lineBase,
      })
    }
  }
}

auditCanvasUnits()
auditFixedInContainedAncestor('homeos')
auditFixedInContainedAncestor('store')
auditPaintContainmentClipsPopover()
auditFlexChildMinSize()
auditDuplicateSelectorConflict()
auditTokenOverrideCollision()
auditStylesheetOrderContract()
auditDeadClassSelectors()

// ── 规则 1：画布单位 vs 视口单位 ───────────────────────────────────────────

/**
 * 缩放开启时 `.app-shell` 是 `transform: scale()` 的画布，`100vw/100vh` 读的是**真实窗口**，
 * 而决定布局的容器查询 `@container hos-canvas` 读的是**画布宽度**。两者在 1366×768 笔记本
 * 与 2560 宽显示器上会分叉到 1.5 倍以上，于是 `min(340px, 38vw)` 这类写法在画布内
 * 「跟着窗口走，不跟着容器走」。壳层为此提供了 `--hos-screen-w/h`（= 画布可见尺寸）。
 *
 * 只统计「尺寸 / 定位」属性；`translate3d(0, 50vh, 0)` 这类纯装饰位移不在此列。
 * `dvh/svh/lvh` 不计 —— 正则要求 `vh` 前面直接是数字，`100dvh` 天然不匹配。
 *
 * **作用域判定**（这是降噪的关键，不判会报出一堆本来就正确的 `100vh`）：
 * 只有渲染在 `ScaledViewport` 里的内容才谈得上「画布 vs 视口」。全仓只有
 * `app/layouts/MainLayout.vue` 渲染 `ScaledViewport`，所以：
 * - 门店端（`homeos-store`）整个没有缩放画布（`use-scaling` / `ScaledViewport` /
 *   `--hos-screen-*` 在那里一次都没出现）→ 不参与；
 * - `/3d-studio`、`/studio/editor` 是**顶层路由**（不在 MainLayout 子树内，见
 *   `app/router/index.ts`）→ 其专属样式表不参与；
 * - 外壳自身（`spa-shell.css`）作用于 `<body>`/`#app` → 不参与。
 */
function auditCanvasUnits() {
  const SIZING_PROPS = new Set([
    'width',
    'height',
    'min-width',
    'min-height',
    'max-width',
    'max-height',
    'inline-size',
    'block-size',
    'inset',
    'inset-block',
    'inset-inline',
    'top',
    'right',
    'bottom',
    'left',
    'flex-basis',
    'font-size',
  ])
  /** 页面级全屏层：不在 `.app-shell` 内，`100vh` 就是它的正确语义。 */
  const BODY_LEVEL = [
    /features\/dashboard\/screensaver\//,
    /features\/earthquake\//,
    /\/public\/static\/scene\//,
    /\/public\/static\/auth\//,
    /kernel\/ui\/screensaver-idle\.css$/,
  ]
  /** 顶层路由专属 / 外壳自身的样式表（见函数注释里的证据）。 */
  const NON_CANVAS_STATIC = [
    /\/public\/static\/3d-studio\//,
    /\/public\/static\/app\.css$/,
    /\/public\/static\/flow-line-editor\.css$/,
    /\/public\/static\/global-log\.css$/,
    /\/public\/static\/spa-shell\.css$/,
    /\/public\/static\/dashboard-fonts\.css$/,
    // `.viewport-frame` 就是缩放壳的最外层视口框（`.app-shell` 的祖先），
    // 这里 `100vw/100dvh` 正是物理视口语义；壳内画布单位由 use-scaling 注入到 `.app-shell`。
    /\/src\/app\/scaled-viewport\.css$/,
  ]

  /** 每个文件只出一条汇总（逐条报会把 150 行清单压掉真正的信号）。 */
  const perFile = new Map()
  for (const source of styleSources) {
    if (source.root === 'store') continue
    if (BODY_LEVEL.some((pattern) => pattern.test(source.rel))) continue
    if (NON_CANVAS_STATIC.some((pattern) => pattern.test(source.rel))) continue
    for (const rule of splitCssRules(source.css, source.lineBase)) {
      for (const decl of declarations(rule.body)) {
        if (!SIZING_PROPS.has(decl.prop)) continue
        // 已经是画布单位（`var(--hos-screen-w, 100vw)` 的 fallback 里也有 `100vw`）：
        // 这正是本规则推荐的写法，不能再报。
        if (decl.value.includes('--hos-screen-')) continue
        if (!/-?\d*\.?\d+(?:vw|vh)\b/.test(decl.value)) continue
        let bucket = perFile.get(source.rel)
        if (!bucket) {
          bucket = { count: 0, firstLine: rule.line, samples: [] }
          perFile.set(source.rel, bucket)
        }
        bucket.count += 1
        if (bucket.samples.length < 3) bucket.samples.push(`${decl.prop}: ${decl.value}`)
      }
    }
  }

  for (const [rel, bucket] of perFile) {
    issues.push({
      rule: 'canvas-vs-viewport-units',
      severity: 'P2',
      file: rel,
      line: bucket.firstLine,
      message: `${bucket.count} 处尺寸/定位用物理窗口单位（${bucket.samples.join('；')}）；缩放态下画布与此不等，应改 var(--hos-screen-w, 100vw) / var(--hos-screen-h, 100dvh)`,
    })
  }
}

// ── 规则 2：`position: fixed` 落在创建包含块的祖先里 ─────────────────────────

/**
 * `transform` / `filter` / `perspective` / `contain: paint|layout|strict|content` /
 * `container-type` 都会把 `position: fixed` 的包含块从视口改成那个祖先。
 * 整页缩放开启时 `.app-shell` 带 `transform`，所以壳内任何 `fixed` 浮层实际是相对
 * **画布**定位的；如果代码按视口写坐标，缩放比不为 1 时就会偏。
 *
 * 判定分三层，逐层收窄（这是把「96 条待确认」压到可读数量的关键）：
 * 1. 同文件祖先链命中 → 确定缺陷（P1，除非已由 JS 换算坐标）；
 * 2. 同文件未命中时，用**跨组件祖先闭包**再判一次：取选择器最后一个 class 反查
 *    产出它的组件，再看该组件的祖先集合里有没有包含块 —— 命中才是缺陷；
 * 3. 两者都判不出（class 由 JS 动态创建、模板里没有）→ 保持 P2 待确认。
 */
function auditFixedInContainedAncestor(root) {
  const containingByClass = containedClassIndex(root)
  /** 每个文件只出一条汇总。 */
  const perFile = new Map()
  /** 已核验为安全的条目（进 meta，不算问题）。 */
  const verified = []
  const push = (rel, line, message) => {
    const bucket = perFile.get(rel)
    if (bucket) {
      bucket.count += 1
      if (bucket.samples.length < 3) bucket.samples.push(message)
      return
    }
    perFile.set(rel, { count: 1, firstLine: line, samples: [message] })
  }

  for (const source of styleSources) {
    if (isGeneratedSceneCopy(source.rel)) continue
    // 规则按 root 调用两次；同一条样式只归它自己的 root（shared 两边都算）。
    if (source.root !== root && source.root !== 'shared' && root !== 'shared') continue
    const rules = splitCssRules(source.css, source.lineBase)
    /** 本文件里创建包含块的选择器（只认「自己就是主体」的那些） */
    const localContaining = new Set()
    for (const rule of rules) {
      if (!declaresContainingBlock(rule.body)) continue
      const subject = subjectClasses(rule.selector)
      if (!subject.length) continue
      localContaining.add(normalizeSelector(rule.selector))
    }
    for (const rule of rules) {
      if (declarationValue(rule.body, 'position') !== 'fixed') continue
      const self = normalizeSelector(rule.selector)
      // 已人工核验并由 JS 换算坐标的，直接记「已核验」而不是当问题报。
      const handled = FIXED_HANDLED_BY_JS.get(self)
      if (handled) {
        verified.push(`\`${self}\`：${handled}`)
        continue
      }
      const verifiedSafe = FIXED_VERIFIED_SAFE.get(self)
      if (verifiedSafe) {
        verified.push(`\`${self}\`：${verifiedSafe}`)
        continue
      }
      const localCaught = ancestorSelectors(self).find((ancestor) => localContaining.has(ancestor))
      if (localCaught) {
        push(source.rel, rule.line, `P1 \`${rule.selector}\`：祖先 \`${localCaught}\` 创建包含块，坐标已不是视口`)
        continue
      }
      // 第 2 层：跨组件祖先闭包。
      const verdict = resolveFixedSafety(self, containingByClass, source.root, source.rel)
      if (verdict === 'safe') continue
      if (verdict) {
        push(source.rel, rule.line, `\`${rule.selector}\`：\`${verdict}\` 在组件祖先链上创建包含块`)
        continue
      }
      push(source.rel, rule.line, `\`${rule.selector}\` 无法静态定位到所属组件，需人工确认祖先链`)
    }
  }

  for (const entry of verified) verifiedLog.push(entry)
  for (const [rel, bucket] of perFile) {
    const hasP1 = bucket.samples.some((sample) => sample.startsWith('P1 '))
    issues.push({
      rule: 'fixed-inside-contained-ancestor',
      severity: hasP1 ? 'P1' : 'P2',
      file: rel,
      line: bucket.firstLine,
      message:
        bucket.count === 1
          ? bucket.samples[0]
          : `${bucket.count} 处 fixed 需确认包含块（${bucket.samples.join('；')}）`,
    })
  }
}

/**
 * 跨组件判定：选择器最后一个 class 是「谁产出的」，那个 class 在**该组件里**的祖先链
 * 有没有包含块。
 *
 * 必须按 class 精确取祖先，不能按组件求并集：并集会把同组件里**兄弟子树**的祖先也带进来，
 * 于是 `.ss-overlay` 会「以自己为祖先」、`.ei-dropdown` 会凭空冒出一个叫 `top` 的祖先。
 *
 * 组件按 **rel 路径**做身份（两套前端各有一个 `App.vue`，只按文件名会互相覆盖），
 * 并用样式来源所属的 root 收窄候选，避免用门店的模板去解释 homeos 的选择器。
 *
 * @returns 祖先 class（命中时） / `'safe'`（能定位且链上干净） / `null`（定位不到）
 */
function resolveFixedSafety(selector, containingByClass, root, sourceRel) {
  const classes = [...selector.matchAll(/\.([a-zA-Z][\w-]*)/g)].map((match) => match[1])
  if (!classes.length) return null
  const target = classes[classes.length - 1]
  // 必须只在该样式**真正服务的组件**里找祖先：`App.vue` 的提示层与壳层内的
  // `VNotification` 都叫 `.notification-container`，按「全仓谁的祖先里有它」去找
  // 会把 App 级元素错误地算进 `.app-shell` 之内。
  const ownerRels = componentsForSource(sourceRel, root)
  if (!ownerRels.size) return null
  const tree = componentTreeFor(root)
  let decided = false
  for (const component of tree) {
    if (!ownerRels.has(component.rel)) continue
    // teleport 内的元素挂到壳层 target，DOM 祖先与模板无关；这类浮层由壳层坐标系
    // （`viewportPointToPopupAnchor` / `getTeleportContainerSize`）定位，不构成本规则缺陷。
    if (component.teleported?.has(target)) return 'safe'
    const set = component.ancestors.get(target)
    if (!set) continue
    decided = true
    for (const ancestor of set) {
      if (containingByClass.has(ancestor)) return ancestor
    }
  }
  return decided ? 'safe' : null
}

/** `.vue` → 它自己；`.css` → 直接 `import` 它的那些 `.vue`（按文件名比对，够用且不依赖打包图）。 */
function componentsForSource(rel, root) {
  if (rel.endsWith('.vue')) return new Set([rel])
  const base = rel.split('/').pop()
  let importers = cssImportersCache.get(base)
  if (!importers) {
    importers = new Set()
    for (const entry of files) {
      if (!entry.rel.endsWith('.vue')) continue
      let text
      try {
        text = readFileSync(entry.file, 'utf8')
      } catch {
        continue
      }
      /**
       * 三种引入形式都要认，否则大量 `.css` 会一律「无法定位」：
       * 1. JS `import './x.css'`；
       * 2. SFC `<style src="./x.css">`（`main-layout.css` 就是这样被引的）；
       * 3. `<style>` 里的 `@import './x.css';`。
       * 直接扫所有 `.css` 字面量即可同时覆盖三者。
       */
      for (const match of text.matchAll(/['"]([^'"]+\.css)['"]/g)) {
        importers.add(`${match[1].split('/').pop()}|${entry.rel}`)
      }
    }
    cssImportersCache.set(base, importers)
  }
  const direct = new Set()
  for (const item of importers) {
    const [name, importer] = item.split('|')
    if (name !== base) continue
    if (importer.startsWith('homeos/frontend/') && root !== 'homeos') continue
    if (importer.startsWith('homeos-store/frontend/') && root !== 'store') continue
    direct.add(importer)
  }
  // 样式表被引入后就是**全局**的：它能命中导入者子树里任何子组件的 class
  // （`switcher.css` 由 `Switcher.vue` 引入，但 `.home-mode-switcher__menu` 定义在
  // `SwitcherMenu.vue`）。所以归属要沿使用关系向下扩一层层。
  return withDescendants(direct, root)
}

/** 把一组组件沿「渲染了哪些子组件」向下扩展到子树闭包（按 rel 定位）。 */
function withDescendants(startRels, root) {
  const result = new Set(startRels)
  const tree = componentTreeFor(root)
  /** rel → 子组件 rel 列表 */
  const children = new Map()
  const keysByBase = new Map()
  for (const component of tree) {
    let list = keysByBase.get(component.name)
    if (!list) {
      list = []
      keysByBase.set(component.name, list)
    }
    list.push(component.rel)
  }
  for (const component of tree) {
    const kids = []
    for (const usage of component.usages ?? []) {
      for (const childRel of keysByBase.get(usage.component) ?? []) kids.push(childRel)
    }
    children.set(component.rel, kids)
  }
  const queue = [...startRels]
  let guard = 0
  while (queue.length && guard < 4000) {
    guard += 1
    const current = queue.pop()
    for (const child of children.get(current) ?? []) {
      if (result.has(child)) continue
      result.add(child)
      queue.push(child)
    }
  }
  return result
}

// ── 公共判定：哪些声明会创建「fixed 包含块」 ────────────────────────────────

/**
 * 会为 `position: fixed` 后代创建包含块的声明。
 *
 * 必须**逐条声明**判，不能用一条正则扫整段 body —— 实测两个假阳性：
 * - `text-transform: uppercase` 里的 `transform` 被 `/transform/` 命中；
 * - `.a.is-open .b { transform: … }` 里 transform 属于 `.b`，却让 `.a` 也被当成包含块。
 *
 * `contain: layout|paint|strict|content` 与 `container-type` 同样会创建包含块；`size` 不会。
 */
function declaresContainingBlock(body) {
  for (const decl of declarations(body)) {
    const value = decl.value.trim()
    if (value === 'none' || value === 'normal') continue
    if (decl.prop === 'transform' || decl.prop === 'filter' || decl.prop === 'perspective') return true
    // backdrop-filter 也会为绝对/固定后代创建包含块（Filters spec），Chrome 已实现。
    if (decl.prop === 'backdrop-filter' || decl.prop === '-webkit-backdrop-filter') return true
    if (decl.prop === 'container-type') return true
    if (decl.prop === 'contain' && /\b(?:paint|layout|strict|content)\b/.test(value)) return true
  }
  return false
}

/** 是否声明了 **paint 包含**（会裁剪后代绘制）。 */
function declaresPaintContainment(body) {
  for (const decl of declarations(body)) {
    if (decl.prop !== 'contain') continue
    if (/\b(?:paint|strict|content)\b/.test(decl.value)) return true
  }
  return false
}

/** 取选择器**最后一个复合选择器**上的 class（= 这条规则真正作用的元素）。 */
function subjectClasses(selector) {
  const last =
    selector
      .split(/[\s>+~]+/)
      .filter(Boolean)
      .pop() ?? ''
  return [...last.matchAll(/\.([a-zA-Z][\w-]*)/g)].map((match) => match[1])
}

// ── 规则 3：`contain: paint` 裁掉向上/向外溢出的浮层 ─────────────────────────

/**
 * 这条是规则 2 的镜像，也是最容易漏的一种：`contain: paint` 会把后代**绘制**裁剪到
 * padding box，而 `z-index` 再高也无法越过裁剪。典型写法是「顶栏加 contain:paint 省一层
 * 模糊，顶栏里的下拉自己 `top: calc(100% + 8px)` 挂在栏外」——下拉被裁掉，只有肉眼能看见。
 *
 * 判定需要 DOM 祖先关系，只能从模板拿。而且必须**跨组件**推导：顶栏 `.tab-bar` 里放的是
 * `<HomeModeSwitcher>`（实际文件 `Switcher.vue`），成员浮层又在 `Switcher` → `PresenceBadge`
 * 的模板里 —— 祖先与后代根本不在同一个 `.vue`。
 */
function auditPaintContainmentClipsPopover() {
  /** class → 声明了 paint 包含的规则 */
  const containedClasses = new Map()
  /** class → 向外溢出的绝对定位规则 */
  const escapingClasses = new Map()

  for (const source of styleSources) {
    if (isGeneratedSceneCopy(source.rel)) continue
    for (const rule of splitCssRules(source.css, source.lineBase)) {
      const classes = [...rule.selector.matchAll(/\.([a-zA-Z][\w-]*)/g)].map((match) => match[1])
      if (!classes.length) continue
      if (declaresPaintContainment(rule.body)) {
        for (const name of classes) containedClasses.set(name, { rel: source.rel, line: rule.line })
      }
      const position = declarationValue(rule.body, 'position')
      if (position !== 'absolute' && position !== 'fixed') continue
      const escapeReason = escapingOffset(rule.body)
      if (!escapeReason) continue
      for (const name of classes) escapingClasses.set(name, { rel: source.rel, line: rule.line, reason: escapeReason })
    }
  }

  if (!containedClasses.size || !escapingClasses.size) return

  const reported = new Set()
  for (const component of componentTreeAll()) {
    for (const edge of component.edges) {
      for (const ancestor of edge.ancestors) {
        const contained = containedClasses.get(ancestor)
        if (!contained) continue
        for (const descendant of edge.classes) {
          const escaping = escapingClasses.get(descendant)
          if (!escaping) continue
          report(ancestor, descendant, contained, escaping, component.rel, '同模板内')
        }
      }
    }
    // 跨组件：后代所在的组件被嵌在别的组件里时，祖先来自**父组件**的层级。
    for (const [descendant, ancestorSet] of component.ancestors) {
      const escaping = escapingClasses.get(descendant)
      if (!escaping) continue
      for (const ancestor of ancestorSet) {
        const contained = containedClasses.get(ancestor)
        if (!contained) continue
        report(ancestor, descendant, contained, escaping, component.rel, '跨组件嵌套')
      }
    }
  }

  function report(ancestor, descendant, contained, escaping, rel, how) {
    const key = `${ancestor}|${descendant}`
    if (reported.has(key)) return
    reported.add(key)
    issues.push({
      rule: 'paint-containment-clips-popover',
      severity: 'P1',
      file: contained.rel,
      line: contained.line,
      message: `\`.${ancestor}\` 有 paint 包含，而 \`.${descendant}\`（${rel}，${how}）向外偏移（${escaping.reason}）—— 浮层会被裁掉，z-index 无效`,
    })
  }
}

/**
 * 计算「每个组件的每个 class 的全部祖先 class」，含**跨组件**层级。
 *
 * 用文件名当组件名（`PresenceBadge.vue` ↔ `<PresenceBadge>`），标签名先经别名表归一
 * （`<HomeModeSwitcher>` → barrel 里的 `as` → `Switcher`）。这是唯一不需要读 TS 类型
 * 就能静态成立的映射。
 *
 * @returns {{ rel: string, edges: {ancestors: string[], classes: string[]}[], ancestors: Map<string, Set<string>>}[]}
 */
function componentTreeFor(root) {
  const cached = componentTreeCache.get(root)
  if (cached) return cached
  const { aliases } = loadSources()
  /**
   * 组件按 **rel 路径**做身份：`homeos/frontend/src/App.vue` 与
   * `homeos-store/frontend/src/App.vue` 同名但模板不同，只按文件名会互相覆盖。
   */
  const components = new Map()
  /** 同模板内的局部父子关系（用于把 usage 的祖先展开） */
  const localParents = new Map()

  for (const entry of files) {
    if (!entry.rel.endsWith('.vue')) continue
    // 跨 root 的组件互不引用：homeos 的模板不会渲染门店的组件，反之亦然。
    if (entry.root !== root && entry.root !== 'shared' && root !== 'shared') continue
    const template = parseVueTemplate(entry.file)
    if (!template) continue
    const name = entry.rel
    const structure = scanTemplateStructure(template.content, template.lineBase)
    const usages = structure.usages.map((usage) => ({
      ancestors: usage.ancestors,
      component: aliases.get(usage.component) ?? usage.component,
    }))
    components.set(name, {
      name: entry.rel
        .split('/')
        .pop()
        .replace(/\.vue$/, ''),
      rel: entry.rel,
      edges: structure.edges,
      usages,
      teleported: new Set(structure.teleported),
    })
    const parents = new Map()
    for (const edge of structure.edges) {
      for (const ancestor of edge.ancestors) {
        for (const child of edge.classes) {
          let set = parents.get(child)
          if (!set) {
            set = new Set()
            parents.set(child, set)
          }
          set.add(ancestor)
        }
      }
    }
    localParents.set(name, parents)
  }

  /**
   * 组件文件名（不含 `.vue`）→ rel 路径列表。
   *
   * 两套前端各有一个 `App.vue`，所以必须允许「一个名字对应多个 rel」；模板里的
   * `<Foo>` / barrel 别名都先归一成文件名再查这张表。
   */
  const keysByBase = new Map()
  for (const [key, entry] of components) {
    let list = keysByBase.get(entry.name)
    if (!list) {
      list = []
      keysByBase.set(entry.name, list)
    }
    list.push(key)
  }

  /** 把一组 class 沿同模板关系向上展开成完整祖先集（含入参自身）。 */
  function expand(name, classes) {
    const parents = localParents.get(name) ?? new Map()
    const result = new Set()
    const queue = [...classes]
    let guard = 0
    while (queue.length && guard < 5000) {
      guard += 1
      const current = queue.pop()
      const direct = parents.get(current)
      if (!direct) continue
      for (const ancestor of direct) {
        if (result.has(ancestor)) continue
        result.add(ancestor)
        queue.push(ancestor)
      }
    }
    for (const item of classes) result.add(item)
    return result
  }

  /** 组件 → Map<局部 class, Set<祖先 class>> */
  const ancestors = new Map()
  for (const [name, entry] of components) {
    const map = new Map()
    for (const edge of entry.edges) {
      for (const child of edge.classes) {
        let set = map.get(child)
        if (!set) {
          set = new Set()
          map.set(child, set)
        }
        for (const ancestor of edge.ancestors) set.add(ancestor)
      }
    }
    ancestors.set(name, map)
  }

  /** 组件 → 组件子树内**所有** class 共有的祖先 class（来自父组件层级）。 */
  const inherited = new Map()
  for (const name of components.keys()) inherited.set(name, new Set())

  // 传播方向：父组件的祖先要传给子组件。
  //
  // 必须分成「子树共有祖先」而不是往子组件的 class 表里逐个塞：像 `Switcher.vue` 的根
  // `.home-mode-switcher` 只是**祖先容器**、自己不是任何边的后代，它在子组件表里没有条目；
  // 如果只往已有条目上并，`tab-bar` 就传不下去（真实踩过：`PresenceBadge` 的浮层只能
  // 看到 `home-mode-switcher`，看不到顶栏）。
  //
  // 层级可能三层以上，因此迭代到不动点。
  for (let round = 0; round < 8; round += 1) {
    let changed = false
    for (const [name, entry] of components) {
      const parentSet = inherited.get(name)
      for (const usage of entry.usages) {
        // `usage.component` 是**文件名**（`<HomeModeSwitcher>` 经别名表归一成 `Switcher`），
        // 而 `components` 的键是 rel 路径 —— 直接用 `known.has` 判定永远为假，跨组件继承
        // 会整条断掉（真实踩过：顶栏的 `contain: paint` 就再也传不到 PresenceBadge 的浮层）。
        const targets = keysByBase.get(usage.component) ?? []
        for (const target of targets) {
          const childSet = inherited.get(target)
          for (const ancestor of expand(name, usage.ancestors)) {
            if (childSet.has(ancestor)) continue
            childSet.add(ancestor)
            changed = true
          }
          for (const ancestor of parentSet) {
            if (childSet.has(ancestor)) continue
            childSet.add(ancestor)
            changed = true
          }
        }
      }
    }
    if (!changed) break
  }

  const tree = [...components.entries()].map(([key, entry]) => {
    const map = ancestors.get(key)
    const inheritedSet = inherited.get(key)
    // 把子树共有祖先并进每个 class 的祖先集合；同时把「只作容器」的 class 也登记上，
    // 这样调用方按 class 查祖先时不会漏。
    for (const ancestor of inheritedSet) {
      for (const set of map.values()) set.add(ancestor)
    }
    for (const edge of entry.edges) {
      for (const item of edge.ancestors) {
        if (map.has(item)) continue
        map.set(item, new Set(inheritedSet))
      }
    }
    return {
      name: entry.name,
      key,
      rel: entry.rel,
      edges: entry.edges,
      usages: entry.usages,
      teleported: entry.teleported,
      ancestors: map,
    }
  })
  componentTreeCache.set(root, tree)
  return tree
}

/** 三个 root 的组件树合并视图（供 `contain: paint` 规则做一次全量配对）。 */
function componentTreeAll() {
  return [...componentTreeFor('homeos'), ...componentTreeFor('store')]
}

/**
 * class → 「声明了包含块属性的规则」索引（跨文件），按 root 分开建。
 *
 * 用于规则 2 的第二层判定：当同文件里找不到祖先时，改用组件祖先闭包里出现的 class
 * 去查这张表。
 */
function containedClassIndex(root) {
  const cached = containedClassIndexCache.get(root)
  if (cached) return cached
  const index = new Map()
  for (const source of styleSources) {
    if (isGeneratedSceneCopy(source.rel)) continue
    // 两套前端互不串味：门店的 `.xxx.is-open` 不该解释 homeos 的选择器。
    if (source.root !== root && source.root !== 'shared' && root !== 'shared') continue
    for (const rule of splitCssRules(source.css, source.lineBase)) {
      if (!declaresContainingBlock(rule.body)) continue
      // 只登记**规则主体**的 class：`.a.is-open .b { transform }` 的 transform 属于 `.b`，
      // 把 `.a` 也算进索引会让「.a 的后代是 fixed」被误判成命中包含块。
      for (const name of subjectClasses(rule.selector)) {
        // 纯状态类无法定位元素（见 STATE_CLASS 注释），不参与祖先判定。
        if (STATE_CLASS.test(name)) continue
        if (!index.has(name)) index.set(name, { rel: source.rel, line: rule.line })
      }
    }
  }
  containedClassIndexCache.set(root, index)
  return index
}

// ── 规则 4：flex 子项缺最小尺寸 ─────────────────────────────────────────────

/**
 * flex 子项的 `min-width/min-height` 默认是 `auto`（= 内容最小尺寸），所以 `flex: 1`
 * 的子项遇到长文本 / 横向滚动容器时**不会缩到 0**，而是把父容器撑破。
 *
 * 静态只能判「父规则与子规则在同一份样式里、且父是 flex 容器」这一层；跨文件与
 * 通过 `:deep()` 打的补丁无法证明，因此只报 P2。
 */
function auditFlexChildMinSize() {
  for (const source of styleSources) {
    if (isGeneratedSceneCopy(source.rel)) continue
    const rules = splitCssRules(source.css, source.lineBase)
    /** 选择器 → 规则（同文件） */
    const bySelector = new Map()
    for (const rule of rules) bySelector.set(normalizeSelector(rule.selector), rule)

    for (const rule of rules) {
      const flex = declarationValue(rule.body, 'flex')
      const grow = declarationValue(rule.body, 'flex-grow')
      const isFlexChild = (flex !== null && /^1(?:\s|$)/.test(flex)) || grow === '1'
      if (!isFlexChild) continue
      const self = normalizeSelector(rule.selector)
      const parent = ancestorSelectors(self)
        .map((ancestor) => bySelector.get(ancestor))
        .find((candidate) => candidate && /flex/.test(declarationValue(candidate.body, 'display') ?? ''))
      if (!parent) continue
      const column = /column/.test(declarationValue(parent.body, 'flex-direction') ?? '')
      const needed = column ? 'min-height' : 'min-width'
      if (declarationValue(rule.body, needed) !== null) continue
      issues.push({
        rule: 'flex-child-missing-min-size',
        severity: 'P2',
        file: source.rel,
        line: rule.line,
        message: `\`${rule.selector}\` 在 flex ${column ? '列' : '行'}容器里取 flex:1，但没写 ${needed}:0 —— 内容会把容器撑破`,
      })
    }
  }
}

// ── 规则 5：同一选择器跨文件冲突 ────────────────────────────────────────────

/**
 * 同一选择器在多个文件里定义**互相冲突**的同一属性时，最终生效值由样式表加载顺序决定，
 * 而加载顺序又取决于懒加载 chunk 的落地时机 —— 表现为「第一次进这个 Tab 和第二次进长得不一样」。
 *
 * 只在同一个 root（homeos / store / shared）内比较：两套前端是独立 bundle，同名工具类
 * 同时存在是设计，不是缺陷。生成的 scene 副本与字体图标表整份跳过。
 */
function auditDuplicateSelectorConflict() {
  /** `${root}\n${atRules}\n${selector}` → Map<file, Map<prop, value>> */
  const table = new Map()
  /**
   * 只在**同一 at-rule 上下文**内比较。
   *
   * 这是最容易造误报的一点：`.hb-nav { display: none }` 写在 `@media (max-width: 860px)`
   * 里、`display: flex` 写在顶层，两者根本不冲突（条件覆盖是设计），但按属性取值比较会把
   * 它们判成「取值不同、看加载顺序」。要求上下文完全相等（含空上下文）才能说明
   * 「两条规则同时生效且互相矛盾」。
   */
  for (const source of styleSources) {
    if (isGeneratedSceneCopy(source.rel)) continue
    if (/font-awesome|font\.min\.css/.test(source.rel)) continue
    for (const rule of splitCssRules(source.css, source.lineBase)) {
      const selector = normalizeSelector(rule.selector)
      // 只比较 class 选择器：`body` / `:root` / `*` 这类基础规则在多个文件里出现是常态。
      if (!selector.startsWith('.')) continue
      const key = `${source.root}\n${rule.atRules.join('|')}\n${selector}`
      let entry = table.get(key)
      if (!entry) {
        entry = new Map()
        table.set(key, entry)
      }
      let decls = entry.get(source.rel)
      if (!decls) {
        decls = new Map()
        entry.set(source.rel, decls)
      }
      for (const decl of declarations(rule.body)) {
        if (decl.prop.startsWith('--')) continue
        decls.set(decl.prop, decl.value)
      }
    }
  }

  for (const [key, perFile] of table) {
    if (perFile.size < 2) continue
    const parts = key.split('\n')
    const root = parts[0]
    const selector = parts.slice(2).join('\n')
    const files = [...perFile.keys()]
    // 3d-studio 的表是**有意分层**的：`studio-plan-secondary.css` / `studio-window-designer.css`
    // 就是靠后置顺序压过 `studio.css`（文件头写明了原因）。这一对不算漂移，
    // 否则会把契约本身报成缺陷。
    if (files.every((file) => file.includes('/3d-studio/'))) {
      const layered = files.some(
        (file) => file.endsWith('studio-plan-secondary.css') || file.endsWith('studio-window-designer.css'),
      )
      if (layered) continue
    }
    // 两个 `public/static` 表只有**同一路由包**里才会同时在场。`PAGE_ASSETS` 把 editor 与
    // studio 拆成了两个互斥清单：`app.css`（editor/display）与 `3d-studio/studio.css`
    // 永远不会一起加载，比较它们的取值只会得到永远不发生的「冲突」。
    if (files.every((file) => file.includes('/public/static/')) && !sharesStaticBundle(files)) continue

    /** @type {Map<string, Map<string, string>>} prop → file → value */
    const byProp = new Map()
    for (const [file, decls] of perFile) {
      for (const [prop, value] of decls) {
        let owners = byProp.get(prop)
        if (!owners) {
          owners = new Map()
          byProp.set(prop, owners)
        }
        owners.set(file, value)
      }
    }
    for (const [prop, owners] of byProp) {
      if (owners.size < 2) continue
      const values = new Set(owners.values())
      if (values.size < 2) continue
      issues.push({
        rule: 'duplicate-selector-conflict',
        severity: 'P2',
        file: files[0],
        message: `\`${selector}\` 的 \`${prop}\` 在 ${files.map((file) => file.split('/').pop()).join(' / ')} 里取值不同（${[...values].join(' / ')}），生效值取决于加载顺序${root === 'store' ? '（门店端）' : ''}`,
      })
    }
  }
}

// ── 规则 6：令牌多源覆盖 ────────────────────────────────────────────────────

/**
 * 令牌链的最终生效值是「按 `main.ts` 的 import 顺序，后加载的赢」。同一条 `--x` 在链条上
 * 被定义多次且取值不同时，读代码的人看到的是先加载那份，运行时生效的是最后一份。
 *
 * 只看 `main.ts` 里 import 的那些样式表，且只看**顶层 `:root`**：写在 `@media` /
 * `[data-theme]` 里的覆盖是有意为之，不算冲突。
 */
function auditTokenOverrideCollision() {
  const entry = join(ROOT, 'homeos/frontend/src/main.ts')
  let text
  try {
    text = readFileSync(entry, 'utf8')
  } catch {
    return
  }
  const order = []
  for (const match of text.matchAll(/^import\s+'([^']+\.css)'/gm)) {
    const resolved = match[1].startsWith('.') ? join('homeos/frontend/src', match[1]) : match[1]
    order.push(resolved.replace(/\\/g, '/'))
  }
  /** @type {Map<string, {file: string, value: string}[]>} */
  const definitions = new Map()
  for (const rel of order) {
    let css
    try {
      css = readFileSync(join(ROOT, rel), 'utf8')
    } catch {
      continue
    }
    for (const rule of splitCssRules(stripCssComments(css), 1)) {
      if (rule.atRules.length) continue
      if (!/:root\b/.test(rule.selector)) continue
      for (const decl of declarations(rule.body)) {
        if (!decl.prop.startsWith('--')) continue
        let list = definitions.get(decl.prop)
        if (!list) {
          list = []
          definitions.set(decl.prop, list)
        }
        list.push({ file: rel, value: decl.value })
      }
    }
  }
  /**
   * 只报「两处**字面量**互相打架」的情形。
   *
   * 令牌链上最常见的一类其实不是冲突：`theme-overrides.css` 把 `--accent` / `--radius-*` /
   * `--premium-*` 这些历史名**别名**到设计系统（`var(--hos-color-accent)` 一类）。
   * 这正是那一层存在的意义 —— 最终真源已经是 `--hos-*`，把它报成「多源冲突」纯属噪声。
   * 真正要抓的是「两个文件各自写死了不同的字面量」，以及「后来的字面量把别名覆盖回去」。
   */
  for (const [name, list] of definitions) {
    if (list.length < 2) continue
    const literals = list.filter((item) => !item.value.includes('var('))
    const distinct = new Set(literals.map((item) => item.value))
    if (distinct.size < 2) continue
    const last = list[list.length - 1]
    const chain = list.map((item) => item.file.split('/').pop()).join(' → ')
    issues.push({
      rule: 'token-override-collision',
      severity: 'P2',
      file: last.file,
      message: `\`${name}\` 在链上被定义 ${list.length} 次、其中字面量取值 ${distinct.size} 种（${chain}），最终生效的是 \`${trimValue(last.value)}\``,
    })
  }
}

// ── 规则 7：样式表加载顺序契约 ──────────────────────────────────────────────

/**
 * `page-assets.ts` 的注释把顺序写成了契约，但没有任何断言。这里把契约变成检查：
 *
 * 1. `studio` 包里 `studio-plan-secondary.css` 必须在 `studio.css` **之后**
 *    （副视图靠后置顺序压过 `studio.css` 里 `:not(#id)` 的隐藏规则）；
 * 2. `index.html` 里 `appearance.css` 必须在 `auth/scene` 四片**之后**
 *    （同为 `:root` 令牌，后加载的赢）；
 * 3. `index.html` 预装的受管样式表顺序必须与 `AUTH_STYLESHEETS` 一致
 *    （不一致时运行时会判成「不在期望集合」→ 摘掉重挂 → 首帧闪烁）。
 */
function auditStylesheetOrderContract() {
  const assetsRel = 'homeos/frontend/src/studio/page-assets.ts'
  let assets = ''
  try {
    assets = readFileSync(join(ROOT, assetsRel), 'utf8')
  } catch {
    return
  }
  const arrays = [...assets.matchAll(/stylesheets\s*:\s*\[([\s\S]*?)\]/g)].map((match) => ({
    urls: [...match[1].matchAll(/'([^']+\.css)'/g)].map((item) => item[1]),
  }))
  for (const { urls } of arrays) {
    if (!urls.length) continue
    const studio = urls.indexOf('/static/3d-studio/studio.css')
    const secondary = urls.indexOf('/static/3d-studio/studio-plan-secondary.css')
    if (studio === -1 || secondary === -1) continue
    if (secondary < studio) {
      issues.push({
        rule: 'static-css-order-contract',
        severity: 'P1',
        file: assetsRel,
        message: `studio-plan-secondary.css 排在第 ${secondary + 1} 位、studio.css 在第 ${studio + 1} 位 —— 契约要求副视图在后`,
      })
    }
  }

  const indexRel = 'homeos/frontend/index.html'
  let index = ''
  try {
    index = readFileSync(join(ROOT, indexRel), 'utf8')
  } catch {
    return
  }
  const links = [...index.matchAll(/<link[^>]+rel="stylesheet"[^>]*href="([^"]+)"[^>]*>/g)].map((match) => match[1])
  const scenePositions = links
    .map((href, position) => ({ href, position }))
    .filter((item) => item.href.startsWith('/static/auth/scene/'))
  const appearance = links.findIndex((href) => href.includes('/static/appearance.css'))
  if (appearance !== -1 && scenePositions.length) {
    const lastScene = Math.max(...scenePositions.map((item) => item.position))
    if (appearance < lastScene) {
      issues.push({
        rule: 'static-css-order-contract',
        severity: 'P1',
        file: indexRel,
        message: `appearance.css 排在第 ${appearance + 1} 条 <link>，仍在 auth/scene 最后一条（第 ${lastScene + 1} 条）之前 —— 令牌会被场景四片反向覆盖`,
      })
    }
  }

  // 第 3 条：index.html 预装顺序必须与 `AUTH_STYLESHEETS`（场景四片 + appearance）逐条一致。
  const managed = [...index.matchAll(/<link[^>]+data-spa-managed[^>]*>/g)].map((match) => {
    const href = /href="([^"]+)"/.exec(match[0])
    return href ? href[1].split('?')[0] : ''
  })
  if (managed.length) {
    const expected = [
      '/static/auth/scene/fonts.css',
      '/static/auth/scene/page.css',
      '/static/auth/scene/scene.css',
      '/static/auth/scene/panel.css',
      '/static/appearance.css',
    ]
    const actual = managed.filter(Boolean)
    if (actual.join('|') !== expected.join('|')) {
      issues.push({
        rule: 'static-css-order-contract',
        severity: 'P1',
        file: indexRel,
        message: `index.html 预装的受管样式表顺序与 AUTH_STYLESHEETS 不一致（${actual.map((item) => item.split('/').pop()).join(' → ')}）—— 运行时会把它们判成「不在期望集合」摘掉重挂，首帧闪烁`,
      })
    }
  }
}

// ── 规则 8：死 class 选择器 ─────────────────────────────────────────────────

/**
 * 判据与 `docs/analysis/optimization-2026-12/prune_dead_css.mjs` 逐条对齐，避免两套口径
 * 给出不同答案（那会把「能不能删」变成看哪个脚本先跑）：
 *
 * 1. 选择器里每个 class 在全仓语料（ts/vue/html/js/mjs）里**直接子串**检索不到；
 * 2. 不是 Vue 过渡类（`*-enter-from` / `*-leave-to` / `*-enter-active`）；
 * 3. 不以语料里出现过的 `` `<prefix>-${…}` `` 动态族前缀开头；
 * 4. 规则体里定义了 `--*` 变量的一律保留（那些变量会被 `var()` 消费）。
 *
 * 只统计「纯 class 选择器」：含元素名 / `*` / `#id` / 属性选择器 / `:not(...)` 的一律跳过
 * —— `*:not(.x)` 里那个 class 只是排除项，删掉整条会改掉对所有元素的样式。
 *
 * 字体图标表整份跳过：图标类名是运行时按名拼接的（`fa-${name}`），静态判活必然误杀。
 */
function auditDeadClassSelectors() {
  const { corpus, chunks } = loadSources()
  const dynamicPrefixes = new Set()
  // 与 prune-dead-css.mjs 同口径（同样必须逐文件匹配，见那边的注释）：
  // `` `${prefix}__query-grid` `` / `` ` ${p}-cal-cell--future` `` 这类整段插值的类名
  // 没有静态前缀可抓 —— 前缀来自 props 或数据表，只能按插值后的字面后缀保护。
  const dynamicSuffixes = new Set()
  for (const chunk of chunks) {
    for (const match of chunk.matchAll(/[`'"]([a-zA-Z][\w-]*?)-\$\{/g)) dynamicPrefixes.add(match[1])
    for (const template of chunk.matchAll(/`[^`]*`/g)) {
      for (const part of template[0].matchAll(/\$\{[^}]+\}([\w-]*)/g)) {
        if (part[1]) dynamicSuffixes.add(part[1])
      }
    }
  }
  const TRANSITION = /-(enter|leave)(-from|-to|-active)?$/

  for (const source of styleSources) {
    if (isGeneratedSceneCopy(source.rel)) continue
    if (/font-awesome|font\.min\.css|ui-icons/.test(source.rel)) continue
    let root
    try {
      root = postcss.parse(source.css, { from: source.rel })
    } catch {
      continue
    }
    const dead = []
    root.walkRules((rule) => {
      if (rule.parent?.type === 'atrule' && rule.parent.name === 'keyframes') return
      const selector = rule.selector
      if (selector.startsWith('@')) return
      const compounds = selector.split(/[\s>,+~]+/).filter(Boolean)
      if (!compounds.length) return
      const purelyClass = compounds.every((compound) =>
        /^\.[a-zA-Z][\w-]*(?::[a-zA-Z-]+(?:\([^)]*\))?)*$/.test(compound),
      )
      if (!purelyClass) return
      const classes = [...selector.matchAll(/\.([a-zA-Z][\w-]{2,})/g)].map((match) => match[1])
      if (!classes.length) return
      const definesVariables = rule.nodes?.some(
        (node) => node.type === 'decl' && String(node.prop || '').startsWith('--'),
      )
      if (definesVariables) return
      const isDead = classes.every(
        (name) =>
          !corpus.includes(name) &&
          !TRANSITION.test(name) &&
          !KEEP_DEAD_CLASSES.has(name) &&
          ![...dynamicPrefixes].some((prefix) => name.startsWith(`${prefix}-`)) &&
          ![...dynamicSuffixes].some((suffix) => name.endsWith(suffix)),
      )
      if (!isDead) return
      dead.push({ selector, line: rule.source?.start?.line })
    })
    if (!dead.length) continue
    const samples = dead
      .slice(0, 3)
      .map((item) => item.selector)
      .join(' / ')
    issues.push({
      rule: 'dead-class-selector',
      severity: 'P2',
      file: source.rel,
      line: dead[0].line,
      message: `${dead.length} 条纯 class 规则全仓零引用（示例：${samples}）`,
    })
  }
}

// ── 工具函数 ────────────────────────────────────────────────────────────────

/**
 * 两个 `public/static` 样式表是否可能同时在场。
 *
 * 依据 `studio/page-assets.ts` 的 `PAGE_ASSETS`：每个路由只挂自己那一份清单，
 * editor 与 studio 的清单互斥（前者含 `app.css` / `renderer.css`，后者含 `3d-studio/*`）。
 * 拿不到清单（门店端没有这个机制）时按「可能同时在场」处理，宁可多报也不漏。
 */
function sharesStaticBundle(files) {
  if (!staticBundleCache) staticBundleCache = buildStaticBundles()
  const bundles = staticBundleCache
  if (!bundles.size) return true
  const memberships = files.map((file) => {
    const url = staticUrlOf(file)
    if (!url) return null
    const set = new Set()
    for (const [index, urls] of bundles) if (urls.has(url)) set.add(index)
    return set
  })
  if (memberships.some((set) => set === null)) return true
  for (const set of memberships) {
    if (!set.size) return true
  }
  for (const member of memberships[0]) {
    if (memberships.every((set) => set.has(member))) return true
  }
  return false
}

/** 把仓库相对路径映射成页面资产里的 `/static/...` URL。 */
function staticUrlOf(rel) {
  const marker = '/public/static/'
  const index = rel.indexOf(marker)
  if (index === -1) return null
  return `/static/${rel.slice(index + marker.length)}`
}

/** 解析 `page-assets.ts` 的 `stylesheets: [...]` 清单。 */
function buildStaticBundles() {
  const bundles = new Map()
  let text = ''
  try {
    text = readFileSync(join(ROOT, 'homeos/frontend/src/studio/page-assets.ts'), 'utf8')
  } catch {
    return bundles
  }
  let index = 0
  for (const match of text.matchAll(/stylesheets\s*:\s*\[([\s\S]*?)\]/g)) {
    const urls = new Set([...match[1].matchAll(/'([^']+\.css)'/g)].map((item) => item[1]))
    if (urls.size) bundles.set(index, urls)
    index += 1
  }
  return bundles
}

/** 把规则体切成声明列表（值里含 `;` 的情形只出现在字符串里，审计语料中不存在）。 */
function declarations(body) {
  const result = []
  for (const match of body.matchAll(/(?:^|;)\s*([-\w]+)\s*:\s*([^;]+)/g)) {
    result.push({ prop: match[1].toLowerCase(), value: match[2].trim() })
  }
  return result
}

/** 取某条声明的值；同名声明出现多次时取**最后一条**（CSS 的真实生效规则）。 */
function declarationValue(body, prop) {
  let found = null
  for (const decl of declarations(body)) {
    if (decl.prop === prop) found = decl.value
  }
  return found
}

/** 选择器归一：折叠空白、去掉多余组合符间距。 */
function normalizeSelector(selector) {
  return selector
    .replace(/\s+/g, ' ')
    .replace(/\s*([>+~])\s*/g, ' $1 ')
    .trim()
}

/**
 * 列出选择器的全部「祖先候选」：按组合符切分后的每个真前缀。
 * `.a > .b .c` → `.a`、`.a > .b`。用于在同文件里找父规则。
 */
function ancestorSelectors(selector) {
  const compounds = selector.split(/\s*([>+~])\s*|\s+/).filter((part) => part !== undefined && part !== '')
  const result = []
  let current = ''
  for (let index = 0; index < compounds.length - 1; index += 1) {
    const part = compounds[index]
    if (part === '>' || part === '+' || part === '~') {
      current += ` ${part}`
      continue
    }
    current = current ? `${current} ${part}` : part
    result.push(current)
  }
  return result
}

/** 绝对/固定定位是否「向外溢出」。返回理由，未溢出返回 null。 */
function escapingOffset(body) {
  for (const prop of ['top', 'bottom', 'left', 'right', 'inset']) {
    const value = declarationValue(body, prop)
    if (value === null) continue
    if (/^-/.test(value)) return `${prop}: ${value}`
    if (prop === 'top' || prop === 'bottom') {
      if (/\b100%/.test(value) || /\bcalc\(100%/.test(value)) return `${prop}: ${value}`
    }
  }
  return null
}

/**
 * 扫描模板：一次遍历同时产出两类结构信息。
 *
 * - `edges`：同模板内的「祖先 class → 后代 class」边（同一元素上的多个 class 不互为祖先）；
 * - `usages`：自定义组件在**哪些 class 之下**被渲染（跨组件祖先推导的输入）。
 *
 * 必须自己走标签而不是用 `audit-lib.scanTags`：后者只看开标签、不维护栈，拿不到祖先链。
 */
function scanTemplateStructure(text, lineBase) {
  const VOID = new Set(['br', 'hr', 'img', 'input', 'meta', 'link', 'source', 'area', 'base', 'col'])
  const edges = []
  const usages = []
  const stack = []
  /**
   * `<Teleport>` 会把内容挂到别处（本仓统一挂壳层 teleport target），DOM 祖先因此
   * **不是**模板祖先。不建模这个，`SwitcherMenu` 里断言的「浮层在 `.tab-bar` 之下」
   * 就是假的 —— 而浮层实际是壳层坐标系，由 `viewportPointToPopupAnchor` 一系处理。
   */
  let teleportDepth = 0
  /** teleport 内的 class：它们挂到壳层，DOM 祖先不是模板祖先。 */
  const teleported = []
  let index = 0
  const length = text.length
  while (index < length) {
    if (text[index] !== '<') {
      index += 1
      continue
    }
    if (text.startsWith('<!--', index)) {
      const end = text.indexOf('-->', index + 4)
      index = end === -1 ? length : end + 3
      continue
    }
    if (text[index + 1] === '/') {
      const match = /^<\/\s*([\w.:-]+)/.exec(text.slice(index, index + 96))
      if (match) {
        if (/^teleport$/i.test(match[1]) && teleportDepth > 0) teleportDepth -= 1
        for (let depth = stack.length - 1; depth >= 0; depth -= 1) {
          if (stack[depth].name === match[1]) {
            stack.length = depth
            break
          }
        }
      }
      const close = text.indexOf('>', index)
      index = close === -1 ? length : close + 1
      continue
    }
    const nameMatch = /^<([a-zA-Z][\w.:-]*)/.exec(text.slice(index, index + 96))
    if (!nameMatch) {
      index += 1
      continue
    }
    let cursor = index + nameMatch[0].length
    let attrs = ''
    while (cursor < length) {
      const ch = text[cursor]
      if (ch === '"' || ch === "'") {
        const quote = ch
        attrs += ch
        cursor += 1
        while (cursor < length && text[cursor] !== quote) {
          attrs += text[cursor]
          cursor += 1
        }
        if (cursor < length) {
          attrs += text[cursor]
          cursor += 1
        }
        continue
      }
      if (ch === '>') break
      attrs += ch
      cursor += 1
    }
    const name = nameMatch[1]
    const selfClosing = attrs.trimEnd().endsWith('/') || VOID.has(name)
    const classes = extractStaticClasses(attrs)
    // 祖先摊平成 class 名列表：本文件只关心「某个祖先是不是 paint 包含 / 包含块」，
    // 不需要还原层级结构。
    const ancestors = teleportDepth > 0 ? [] : stack.flatMap((frame) => frame.classes)
    if (teleportDepth > 0) teleported.push(...classes)
    if (classes.length && ancestors.length) {
      edges.push({ ancestors, classes, line: lineBase + countNewlines(text, index) })
    }
    // 首字母大写的标签才会是自定义组件；原生标签不会命中组件表。
    if (/^[A-Z]/.test(name)) {
      usages.push({ component: name, ancestors })
    }
    if (!selfClosing) {
      stack.push({ name, classes })
      if (/^teleport$/i.test(name)) teleportDepth += 1
    }
    index = cursor + 1
  }
  return { edges, usages, teleported }
}

/**
 * 从属性串里取**静态**类名。
 *
 * 静态 `class="a b"` 直接按空白切；动态 `:class` 只取字面量字符串（`'a'` / `"a"`），
 * 绝不把表达式里的标识符当类名 —— 否则 `:class="showPresenceBadge ? 'x' : 'y'"`
 * 会把 `showPresenceBadge` 变成「类名」，整条祖先链随即可疑起来。
 * 对象语法 `{ 'a': cond }`、数组语法 `['a', cond && 'b']` 都能正确取到 `a` / `b`。
 */
function extractStaticClasses(attrs) {
  const names = []
  for (const match of attrs.matchAll(/(?:^|\s)class\s*=\s*"([^"]*)"/g)) {
    for (const token of match[1].split(/\s+/)) {
      if (/^[a-zA-Z][\w-]*$/.test(token)) names.push(token)
    }
  }
  for (const match of attrs.matchAll(/(?:^|\s)class\s*=\s*'([^']*)'/g)) {
    for (const token of match[1].split(/\s+/)) {
      if (/^[a-zA-Z][\w-]*$/.test(token)) names.push(token)
    }
  }
  for (const match of attrs.matchAll(/(?:^|\s)(?::class|v-bind:class)\s*=\s*"([^"]*)"/g)) {
    for (const literal of match[1].matchAll(/'([^']*)'|"([^"]*)"/g)) {
      const value = literal[1] ?? literal[2] ?? ''
      for (const token of value.split(/\s+/)) {
        if (/^[a-zA-Z][\w-]*$/.test(token)) names.push(token)
      }
    }
  }
  for (const match of attrs.matchAll(/(?:^|\s)(?::class|v-bind:class)\s*=\s*'([^']*)'/g)) {
    for (const literal of match[1].matchAll(/'([^']*)'|"([^"]*)"/g)) {
      const value = literal[1] ?? literal[2] ?? ''
      for (const token of value.split(/\s+/)) {
        if (/^[a-zA-Z][\w-]*$/.test(token)) names.push(token)
      }
    }
  }
  return names
}

function countNewlines(text, upTo) {
  let count = 0
  for (let index = 0; index < upTo && index < text.length; index += 1) if (text[index] === '\n') count += 1
  return count
}

function trimValue(value) {
  return value.length > 48 ? `${value.slice(0, 48)}…` : value
}

/**
 * 模块级源码索引：语料文本 + 组件别名表。两者共用一次文件遍历，
 * 拆开会让同一批文件被读两遍（约 17MB × 2）。
 */
function loadSources() {
  if (sourceIndex !== null) return sourceIndex
  const roots = [
    'homeos/frontend/src',
    'homeos-store/frontend/src',
    'packages/shared',
    'homeos/frontend/index.html',
    'homeos-store/frontend/index.html',
  ]
  const chunks = []
  /** 组件名 → 组件文件名（不含 .vue）。含 barrel 别名与 import 别名。 */
  const aliases = new Map()

  const rememberAlias = (name, modulePath) => {
    const base = modulePath
      .split('/')
      .pop()
      .replace(/\.vue$/, '')
    if (!name || !base || name === 'default') return
    aliases.set(name, base)
  }

  const collectAliases = (text) => {
    for (const match of text.matchAll(/export\s*\{([^}]*)\}\s*from\s*['"]([^'"]+\.vue)['"]/g)) {
      for (const spec of match[1].split(',')) {
        const trimmed = spec.trim()
        if (!trimmed) continue
        const aliasMatch = /^([\w$]+)\s+as\s+([\w$]+)$/.exec(trimmed)
        if (aliasMatch) rememberAlias(aliasMatch[2], match[2])
        else rememberAlias(trimmed, match[2])
      }
    }
    for (const match of text.matchAll(/import\s+([A-Za-z_$][\w$]*)\s+from\s+['"]([^'"]+\.vue)['"]/g)) {
      rememberAlias(match[1], match[2])
    }
    for (const match of text.matchAll(/import\s*\{([^}]*)\}\s*from\s*['"]([^'"]+\.vue)['"]/g)) {
      for (const spec of match[1].split(',')) {
        const trimmed = spec.trim()
        if (!trimmed) continue
        const aliasMatch = /^([\w$]+)\s+as\s+([\w$]+)$/.exec(trimmed)
        if (aliasMatch) rememberAlias(aliasMatch[2], match[2])
        else rememberAlias(trimmed, match[2])
      }
    }
  }

  for (const root of roots) {
    const absolute = join(ROOT, root)
    let isFile = false
    try {
      isFile = Boolean(readFileSync(absolute, 'utf8'))
    } catch {
      isFile = false
    }
    if (isFile) {
      chunks.push(readFileSync(absolute, 'utf8'))
      continue
    }
    for (const file of walk(absolute, ['.ts', '.vue', '.html', '.js', '.mjs'])) {
      if (file.includes('/vendor/') || file.includes('/node_modules/')) continue
      let text
      try {
        text = readFileSync(file, 'utf8')
      } catch {
        // 读不到的语料不算引用；下一轮真实文件仍会被扫到
        continue
      }
      chunks.push(text)
      if (file.endsWith('.ts') || file.endsWith('.vue')) collectAliases(text)
    }
  }

  sourceIndex = { corpus: chunks.join('\n'), chunks, aliases }
  return sourceIndex
}

process.exit(
  finish(
    'geometry-audit',
    issues,
    {
      scannedStyleSources: styleSources.length,
      declaredIssues: issues.length,
      fixedVerifiedSafe: verifiedLog.length,
      corpusKB: Math.round(loadSources().corpus.length / 1024),
    },
    { failOn: ['P0', 'P1'] },
  ),
)
