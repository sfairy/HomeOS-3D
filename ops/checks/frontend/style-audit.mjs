#!/usr/bin/env node
/**
 * 样式审计：把「能写出来、构建也能过、但会腐化」的 CSS 问题找出来。
 *
 * 与 `ops/lib/check-css-syntax.mjs` 的分工：
 * - 那个管**语法**（esbuild 解析失败 / 残缺规则），是构建阻断；
 * - 这个管**结构**（未定义变量、层级越界、重复块、布局属性动画…），是审计报告。
 *
 * 为什么需要它：`check:css-syntax` 只扫 `src`，两套前端的 `public/static/*.css`
 * （含 5894 行 `app.css`）长期不在任何静态检查里；而 `!important`、硬编码色、
 * 布局属性动画这类问题**永远不会**让构建失败，只能靠定期审计。
 *
 * 用法：
 *   node ops/checks/frontend/style-audit.mjs            # 只报告
 *   node ops/checks/frontend/style-audit.mjs --check    # P1 及以上即失败
 *   node ops/checks/frontend/style-audit.mjs --json     # 机器可读摘要
 *
 * 豁免口径（写死在这里而不是散在各处）：
 * - `studio/runtime`、`studio/chrome`、`studio/authoring` 是独立 3D 视觉系统，
 *   颜色与层级按视觉稿走，不参与「令牌化 / 硬编码色」判定；
 * - `public/static` 里的第三方与压缩产物（`*.min.css`、`vendor/`）整份跳过。
 */
import { readFileSync } from 'node:fs'
import {
  collectAuditFiles,
  collectVarDefinitions,
  collectVarUsages,
  finish,
  isGeneratedSceneCopy,
  isVisualExempt,
  attrValue,
  hasAttr,
  parseVueScript,
  parseVueStyles,
  parseVueTemplate,
  scanTags,
  splitCssRules,
  stripCssComments,
} from './audit-lib.mjs'

/** 令牌化 z-index 的合法上界：主应用令牌表覆盖 -1..50（壳层）与 100+（浮层带）。 */
const SHELL_Z_TOKEN_RANGE = 60

/** 单文件硬编码颜色超过这个数才报：零散一两处是常态，密集出现才是需要收敛的信号。 */
const HARDCODED_COLOR_THRESHOLD = 40

/** 布局属性：出现在 `transition` 里即逐帧触发布局。 */
const LAYOUT_PROPS = ['width', 'height', 'top', 'right', 'bottom', 'left', 'margin', 'padding', 'inset']
const LAYOUT_PROP_PATTERN = new RegExp(`(?:^|[,\\s])(?:${LAYOUT_PROPS.join('|')})(?:-[a-z]+)?(?:\\s|,|$)`, 'i')

/** 审计不覆盖的静态产物。 */
const SKIP_FILE = /\.min\.css$|\/vendor\/|\/static\/vendor\//

/** 令牌定义表：整份文件都是 `--x: #hex`，不参与「裸色值密度」统计。 */
const DEFINES_TOKENS = /(?:^|\/)(?:design-tokens|app-premium-tokens|theme)\.css$/

/**
 * 已知且**有意**的跨文件重复：每条必须写清为什么不能合并。
 *
 * 这些不是漏网，而是「合并之后会在某个加载顺序下丢样式」——比如只为设置面板
 * 服务的颜色类必须自己写一份，否则地震模块的样式表没挂载时面板会掉色。
 * 新增条目要求同一份 justification，不允许只写「已知」。
 */
/**
 * 已知且**有意**保留布局属性过渡的元素：进度条 / 拖拽手柄 / 折叠面板。
 *
 * 为什么不全改成 `transform: scaleX()`：这批元素的「填充」是渐变或内嵌 1px 描边，
 * 缩放会把渐变压扁、把描边拉细/拉粗，视觉上与设计稿不等价；拖拽手柄的 left/top
 * 由指针坐标直接写入，改 transform 还要同步改 JS 坐标系。宽度/高度变化在这里
 * **就是语义本身**（进度、折叠、指针位置），所以保留并记录理由。
 *
 * 真正该改的是「宽度恒为 100%、却还声明 width 过渡」的那类冗余声明 ——
 * `.v-progress__fill--glow` 就是实例，已修。新增条目必须给出同类理由。
 */
const INTENTIONAL_LAYOUT_TRANSITIONS = new Map([
  ['.hb-percentage-fill', '柱状填充高度=数据百分比；填充是渐变 + 1px 内描边，scaleY 会压扁渐变并把描边拉细'],
  ['.hb-percentage-value', '数值标签贴着柱顶移动，位移量由百分比算出，属定位而非可合成位移'],
  ['.companion-hud__bar', '音量/电平柱高度按 RMS 实时变化，视觉语义就是高度'],
  ['.avh-wave__bar', '语音波形柱高，同上'],
  ['.battery-body-fill', '电量填充宽度 + 渐变，同柱状图理由'],
  ['.device-health__factor-bar', '健康分因子条宽度，由数值直接驱动'],
  ['.earthquake-history-view__tab::after', '标签下划线宽度跟随文字宽度（内容相关），scaleX 需先量文字宽'],
  ['.eew-slide-fill', '滑动解锁进度宽度，由指针位置写入'],
  ['.eew-slide-handle', '滑动解锁手柄 left 由指针坐标写入'],
  ['.color-picker-thumb', '取色器滑块 left/top 由指针坐标写入'],
  ['.home-mode-panel .hm-batch-panel', '折叠面板用 max-height 做展开，内容高度未知，transform 无法表达'],
  ['.mm-dot', '分页点激活时宽度变大（形态变化），不是位移'],
  ['.asset-upload-bar__fill', '上传进度宽度，由上传进度驱动'],
  ['.sm-batch-panel', '折叠面板 max-height，同 hm-batch-panel'],
  ['.charge-battery__fill', '充电进度填充宽度 + 渐变'],
  ['.fav-progress__fill', '收藏卡进度条宽度'],
  ['.agent-dock-preview__avatar', '预览头像位置随拖拽写入 left/top'],
  ['.agent-rail-meter__fill', '电平表填充宽度'],
  ['.vox-throttle__meter > span', '语音节流表填充宽度'],
  ['.license-progress__fill', '授权有效期进度条宽度（渐变填充）'],
  ['.settings-hub-subnav__btn::after', '下划线宽度跟随文字宽度'],
  ['.settings-sidebar--desktop', '设置侧栏展开/收起，宽度变化即语义（内容按宽自适应）'],
  ['.settings-orch-insertion', '插入提示位 left 由目标 Tab 的位置算出'],
  ['.settings-orch-indicator', 'Tab 指示条宽度随激活项文字宽度变化'],
  ['.sun-marker', '日出日落标记按时间在 60s 内缓慢平移（left 百分比由时间算出）'],
  ['.interaction3d-stage .i3d-device-cover-panel', '3D 舞台内窗帘面板宽度表示开合度'],
  ['.interaction3d-stage .i3d-device-cover-slat:after', '窗帘叶片左右收合，right/left 表示开合'],
  ['.i3d-nas-bar', 'NAS 容量条宽度'],

  // ── 3D 设备视觉（renderer.css）：几何即语义，缩放会压扁渐变/描边 ──
  ['.hb-electric-bed-select-trigger > i:after', '下拉箭头指示位随展开状态上下移动 2px'],
  ['.hb-cover-visual-panel', '窗帘开合度直接映射为面板宽度'],
  ['.hb-cover-visual-slat:after', '窗帘叶片左右收合，right/left 表示开合'],
  ['.hb-airer-visual-lifts', '晾衣架升降高度即状态本身'],
  ['.hb-airer-visual-rack', '晾衣杆位置由升降高度算出'],
  ['.hb-light-color-picker:after', '取色盘指示环跟随指针 top/left'],
  ['.hb-light-color-picker-glow', '取色盘光晕跟随指针 top/left'],
  ['.hb-light-color-picker-handle', '取色盘手柄跟随指针 top/left'],
  ['.hb-climate-temperature-thumb', '温控旋钮手柄跟随拖拽，width/height 表示握持态'],
  ['.hb-climate-temperature-dial.is-dragging .hb-climate-temperature-thumb', '拖拽中放大握持态宽度'],
  ['.hb-climate-select-trigger > i:after', '下拉箭头指示位随展开状态上下移动'],
  ['.afh-pos-card__cross-h, .afh-pos-card__cross-v', '浮动部件定位卡上的十字辅助线跟随预览点'],
  ['.afh-pos-card__dot', '定位卡上的预览点跟随指针 left/top'],

  // ── 3D 舞台（stage.css）：同上 ──
  ['.interaction3d-stage .i3d-lock-detail-gauge', '门锁电量/开度条宽度由数据驱动'],
  ['.interaction3d-stage .i3d-light-panel', '灯光面板展开动画以宽度表达（内容按宽自适应）'],
  ['.interaction3d-stage .i3d-light-panel.is-open', '同上，展开态'],
  ['.interaction3d-stage .i3d-navigation .i3d-module-tabs', '模块 Tab 指示条宽度随激活项文字宽变化'],
  ['.interaction3d-stage .i3d-car-track i', '扫地机轨迹条宽度表示进度'],
])

const INTENTIONAL_DUPLICATES = new Map([
  [
    '.eew-c-warn-soft',
    '告警层（earthquake.css）与设置面板（earthquake-section.css）各自挂载，谁先加载不确定；合并到任一方都会在另一方单独出现时掉色',
  ],
  ['.hidden-scrollbar', '安防监控面板与安防主视图各自可独立挂载；这是两行工具类，合并需要一个双方都必然加载的公共表'],
  [
    '.ef-picker-pop-enter-active, .ef-picker-pop-leave-active',
    '过渡类在 kernel/ui/ui.css 与外观布局 layout.css 各写一份：后者不保证前者已加载',
  ],
  ['.ef-picker-pop-enter-from, .ef-picker-pop-leave-to', '同上，与 enter/leave-active 成对出现'],
  [
    '.studio-chrome-root.sc-shell--library-rail .studio-shell',
    '静态 studio.css 与打包 chrome.css 各写一份：前者由 page-assets 在渲染前预装，保证首帧栅格就是对的；后者随 StudioView 的 chunk 到达后接管。删掉静态那份会在 chunk 到达前闪一次错位栅格',
  ],
  ['.studio-chrome-root.sc-shell--plan-focus .studio-shell', '同上（平面聚焦列宽）：首帧预装 + chunk 接管'],
  [
    '.studio-chrome-root.sc-shell--library-rail.sc-shell--plan-focus .studio-shell',
    '同上（库折叠 + 平面聚焦同时生效）',
  ],
  [
    '.studio-chrome-root .library-panel.is-collapsed, .studio-chrome-root.sc-shell--library-rail .library-panel, .studio-chrome-root .details-panel.is-collapsed, .studio-chrome-root.sc-shell--plan-focus .details-panel',
    '同上：折叠/隐藏面板的可见性规则必须在首帧就位，否则会看到面板先出现再被收起',
  ],
  [
    'dialog:modal',
    '`app.css` 与 `3d-studio/studio.css` 是两个独立的固定路径样式表：前者服务仪表盘与展示页，后者只在户型图编辑器挂载；各自必须能单独工作，不能依赖另一张已加载',
  ],
  [
    '.i3d-floor-entry-dialog',
    '`app.css` 服务 2D 壳（弹窗挂在 2D body），`runtime.css` 随 3D 编辑器模块加载；两张表各自都要能单独给出正确宽度',
  ],
])

/** @type {import('./audit-lib.mjs').Issue[]} */
const issues = []

const files = collectAuditFiles().filter((entry) => !SKIP_FILE.test(entry.rel))

// ── 第一遍：把所有样式片段收集起来，供「未定义变量」做全局判定 ──
/** @type {{ rel: string, css: string, lineBase: number, kind: 'src'|'static' }[]} */
const segments = []
for (const entry of files) {
  if (entry.kind === 'src' && entry.rel.endsWith('.vue')) {
    for (const style of parseVueStyles(entry.file)) {
      if (style.src) continue // 外链样式表会以 .css 条目单独扫描
      segments.push({ rel: entry.rel, css: style.content, lineBase: style.lineBase, kind: 'src', scoped: style.scoped })
    }
  } else if (entry.rel.endsWith('.css')) {
    segments.push({
      rel: entry.rel,
      css: readFileSync(entry.file, 'utf8'),
      lineBase: 1,
      kind: entry.kind,
      scoped: false,
    })
  }
}

const definedVars = new Set()
for (const segment of segments) {
  for (const name of collectVarDefinitions(stripCssComments(segment.css))) definedVars.add(name)
}

// 变量还会由模板内联样式（`:style="{ '--x': v }"`）和运行时 TS 写入。
// 不把它们算进「已定义」，175 条里头会有一百多条是误报。
for (const entry of files) {
  if (!entry.rel.endsWith('.vue') && !entry.rel.endsWith('.ts')) continue
  const template = entry.rel.endsWith('.vue') ? parseVueTemplate(entry.file) : null
  const sources = [template?.content ?? '', entry.rel.endsWith('.vue') ? parseVueScript(entry.file) : '']
  if (entry.rel.endsWith('.ts')) sources.push(readFileSync(entry.file, 'utf8'))
  for (const source of sources) {
    for (const match of source.matchAll(/['"`](--[\w-]+)['"`]\s*:/g)) definedVars.add(match[1])
    // style.setProperty('--x', ...) 与 el.style['--x'] = ... 两种运行时写法
    for (const match of source.matchAll(/setProperty\(\s*['"`](--[\w-]+)['"`]/g)) definedVars.add(match[1])
  }
}

/**
 * 类名 → 它出现过的标签名集合（只看 `.vue` 模板里的静态 `class="..."`）。
 *
 * 用途是区分「这个类是按钮还是纯展示的卡片」：`:focus-visible` 只对可聚焦元素有意义，
 * 挂在 `<div>` / `<article>` 上是永远不会匹配的死分支 —— 而这类分支最危险的地方在于
 * 它能让「缺焦点分支」的检查通过，给人已修好的错觉。
 */
const FOCUSABLE_TAGS = new Set(['button', 'a', 'input', 'select', 'textarea', 'summary', 'details'])

/**
 * 确定**不可聚焦**的原生标签。只有落在这个集合里的标签才敢断言「焦点分支是死的」——
 * 组件标签（`<RouterLink>` 渲染成 `<a>`、`<HosSelect>` 内部是原生 select）从模板上看
 * 不出最终标签，一律视为「未知」，不参与断言。宁可漏报，也不要制造假红。
 */
const INERT_TAGS = new Set([
  'div',
  'span',
  'p',
  'li',
  'ul',
  'ol',
  'dl',
  'dt',
  'dd',
  'section',
  'article',
  'header',
  'footer',
  'main',
  'nav',
  'aside',
  'figure',
  'figcaption',
  'table',
  'thead',
  'tbody',
  'tr',
  'td',
  'th',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'img',
  'i',
  'b',
  'strong',
])

/** @type {Map<string, Set<string>>} 类名 → 出现过的标签名（含 `:focusable` 标记） */
const classTags = new Map()
for (const entry of files) {
  if (!entry.rel.endsWith('.vue')) continue
  const template = parseVueTemplate(entry.file)
  if (!template) continue
  for (const tag of scanTags(template.content, template.lineBase)) {
    // 带 tabindex / role=button 的任意元素也算可聚焦
    const focusable =
      FOCUSABLE_TAGS.has(tag.name) || hasAttr(tag.attrs, 'tabindex') || attrValue(tag.attrs, 'role').value === 'button'
    // 必须要求属性边界：`trigger-class="…"` 里的 `class="…"` 是子串，
    // 不加 `\s` 前缀会把「传给组件的 class 参数」当成宿主元素的 class。
    for (const match of tag.attrs.matchAll(/(?:^|\s)(?::class|class)="([^"]*)"/g)) {
      for (const token of match[1].split(/\s+/)) {
        if (!token || /[{}'"]/.test(token)) continue
        const bucket = classTags.get(token) ?? new Set()
        bucket.add(focusable ? `${tag.name}:focusable` : tag.name)
        classTags.set(token, bucket)
      }
    }
  }
}

/**
 * 该类名是否**只**出现在确定不可聚焦的原生标签上。
 * 只要有一条命中组件标签、可聚焦标签或查不到，就返回 false（不报）。
 */
function isFocusNeverMatched(className) {
  const tags = classTags.get(className)
  if (!tags || tags.size === 0) return false
  return [...tags].every((tag) => !tag.endsWith(':focusable') && INERT_TAGS.has(tag))
}

// ── 第二遍：逐段跑规则 ──
/** @type {Map<string, { rel: string, line: number, fingerprint: string }[]>} */
const selectorIndex = new Map()
/** 已在文件里写明 `/* color-debt: … *\/` 的：色值债务已声明，仍计入 meta 统计但不逐条报。 */
const acknowledgedColorDebt = new Map()

/** 已在文件里写明 `/* important-rationale: … *\/` 的：不再作为待办提示。 */
const documentedImportant = new Set()
const importantPerFile = new Map()
const colorPerFile = new Map()

for (const segment of segments) {
  const { rel, css, lineBase, kind, scoped } = segment
  const exempt = isVisualExempt(rel)
  // 注释里会写 CSS 片段做说明，先剥掉再跑基于正则的规则，避免把散文当代码。
  const plain = stripCssComments(css)

  // 1) 未定义且无 fallback 的变量。带 fallback 的不报：那是刻意的运行时注入兜底。
  for (const usage of collectVarUsages(plain)) {
    if (usage.hasFallback || definedVars.has(usage.name)) continue
    issues.push({
      rule: 'undefined-var',
      severity: 'P2',
      file: rel,
      message: `var(${usage.name}) 在全部样式中无定义且无 fallback`,
    })
  }

  // 2) 非令牌 z-index：只报越过壳层令牌带的孤立值，小的局部层叠不报。
  //    静态壳层（spa-shell / display-boot / studio-loading）刻意用接近 MAX 的值压住启动遮罩，
  //    属设计而非债务，因此这条规则只作用于 `src`。
  if (kind === 'src') {
    for (const rule of splitCssRules(css, lineBase)) {
      for (const match of rule.body.matchAll(/(?:^|[;\s])z-index\s*:\s*(-?\d+)/g)) {
        const value = Number(match[1])
        if (Math.abs(value) < SHELL_Z_TOKEN_RANGE) continue
        issues.push({
          rule: 'non-token-z-index',
          severity: exempt ? 'P2' : 'P1',
          file: rel,
          line: rule.line,
          message: `${rule.selector} 使用裸 z-index:${value}，应走 --z-* 令牌`,
        })
      }
    }
  }

  // 3) !important 密度：记录，供基线对比；不过阈值不逐条报。
  if (/important-rationale:/.test(css)) documentedImportant.add(rel)
  const importantCount = (plain.match(/!important/g) ?? []).length
  if (importantCount) {
    importantPerFile.set(rel, (importantPerFile.get(rel) ?? 0) + importantCount)
  }

  // 4) 硬编码颜色密度（3D 视觉系统豁免）。
  //    `var(--token, #hex)` 里的 hex 是**兜底值**，该文件其实已经令牌化了 ——
  //    把它算进密度会让「已经收敛好的文件」看起来比没收敛的还糟。
  // 令牌定义表本身就是一堆 `--x: #hex`，对它统计「裸色值」没有意义；
  // 生成副本（sync:scene 产物）同理 —— 改它会在下次同步被覆盖。
  if (!exempt && !DEFINES_TOKENS.test(rel) && !isGeneratedSceneCopy(rel)) {
    const outside = stripVarFallbacks(plain)
    const hexCount = (outside.match(/#[0-9a-fA-F]{3,8}\b/g) ?? []).length
    const rgbaCount = (outside.match(/rgba?\(/g) ?? []).length
    const total = hexCount + rgbaCount
    if (total > 0) colorPerFile.set(rel, (colorPerFile.get(rel) ?? 0) + total)
    // 声明过 `/* color-debt: … *\/` 的文件：债务仍然计入 meta（趋势数据不能丢），
    // 但不再逐条刷屏 —— 有的是设计调色板（每个色相是独立设计选择），
    // 有的是整层遗留外观表（令牌化等于重做视觉，属另一个项目）。
    // 理由文本里常有 `*`（如 `--hos-line-*` 这种刻度名），所以必须非贪婪跨行，
    // 不能用 `[^*]*` —— 那会在第一个星号处停下，导致整条声明被当成没写。
    const ack = /color-debt:([\s\S]*?)\*\//.exec(css)
    if (ack) {
      acknowledgedColorDebt.set(rel, { hex: hexCount, total, reason: ack[1].trim().slice(0, 120) })
    } else if (hexCount >= HARDCODED_COLOR_THRESHOLD) {
      issues.push({
        rule: 'hardcoded-color-density',
        severity: 'P2',
        file: rel,
        message: `${hexCount} 个裸 hex 色（已排除 var() 兜底值），建议收敛到 --hos-* / --hb-* 令牌；若属设计调色板或整层遗留外观，补一条 color-debt 注释说明理由`,
      })
    }
  }

  // 5) 布局属性动画：只报 transition（@keyframes 里的 width/height 多为静态计量条，误报太多）。
  for (const rule of splitCssRules(css, lineBase)) {
    for (const match of rule.body.matchAll(/(?:^|[;\s])transition\s*:\s*([^;}]+)/g)) {
      const value = match[1]
      if (!LAYOUT_PROP_PATTERN.test(value)) continue
      if (INTENTIONAL_LAYOUT_TRANSITIONS.has(rule.selector)) continue
      issues.push({
        rule: 'layout-animating-transition',
        severity: 'P2',
        file: rel,
        line: rule.line,
        message: `${rule.selector} 的 transition 命中布局属性（${value.trim()}），逐帧触发布局`,
      })
    }
  }

  // 6) 跨块重复声明：同一选择器 + 同一声明体出现多次（含跨文件）。
  //    生成副本（sync:scene 产物）不参与：它们的重复是设计，不是债务。
  // `<style scoped>` 里的选择器会被编译成 `[data-v-xxx]` 变体，运行时并不相干，
  // 两个组件各写一份同声明属正常，不算「跨文件重复」。
  if (!isGeneratedSceneCopy(rel) && !scoped) {
    for (const rule of splitCssRules(css, lineBase)) {
      // `@keyframes` 内部的 `from` / `to` / `50%` 不是选择器。不同动画里出现同名步骤
      // （甚至同样的 `transform: none`）是常态，不能算跨文件重复。
      if (isKeyframeStep(rule.selector, rule.atRules)) continue
      const fingerprint = normalizeBody(rule.body)
      if (fingerprint.length < 40) continue
      const key = `${rule.selector}\u0000${fingerprint}`
      const bucket = selectorIndex.get(key) ?? []
      bucket.push({ rel, line: rule.line, fingerprint })
      selectorIndex.set(key, bucket)
    }
  }

  // 7) :hover 独有显现：默认隐藏、仅 hover 恢复，且无 focus-visible / focus-within 等价分支。
  collectHoverOnlyReveals(rel, css, lineBase)

  // 9) 孪生块漂移：两个 at-rule 分支的内容高度重合却已不一致。
  //    成因是「同一组声明要同时挂在两个互斥条件下」（@media 触控 + @container 窄画布），
  //    CSS 没有「二者任一成立」的写法，只能写两份 —— 于是改一侧忘另一侧就成了必然。
  //    这里把「已经漂移」变成可报告的条目，而不是等用户发现平板和桌面长得不一样。
  collectTwinBlockDrift(rel, css, lineBase)

  // 8) 死焦点分支：`:focus-visible` 写在了永远不可能获得焦点的元素上。
  //    最典型的成因是「为了通过 hover-only-reveal 检查」而随手加一条，
  //    实则 div / article 本身不可聚焦 —— 键盘用户什么都不会看到。
  for (const rule of splitCssRules(css, lineBase)) {
    if (!/:focus-visible/.test(rule.selector)) continue
    for (const single of rule.selector.split(',')) {
      const className = /^\s*\.([\w-]+):focus-visible/.exec(single)?.[1]
      if (!className || !isFocusNeverMatched(className)) continue
      issues.push({
        rule: 'dead-focus-visible',
        severity: 'P2',
        file: rel,
        line: rule.line,
        message: `.${className} 上的 :focus-visible 永远不会匹配（该元素不可聚焦）：改用 :focus-within，或删掉这条分支`,
      })
    }
  }
}

// 汇总重复块（只报跨文件的，同文件重复多为响应式分档，属正常）。
for (const [key, bucket] of selectorIndex) {
  const uniqueFiles = new Set(bucket.map((entry) => entry.rel))
  if (uniqueFiles.size < 2) continue
  const selector = key.split('\u0000')[0]
  if (INTENTIONAL_DUPLICATES.has(selector)) continue
  issues.push({
    rule: 'duplicate-rule-across-files',
    severity: 'P2',
    file: [...uniqueFiles].sort()[0],
    line: bucket[0].line,
    message: `选择器 ${selector} 的同一份声明体出现在 ${uniqueFiles.size} 个文件（${[...uniqueFiles].sort().join('、')}）`,
  })
}

// 单文件 !important 密度：超过 25 条列出来，供 Phase 3 收敛时对照。
for (const [rel, count] of [...importantPerFile].sort((a, b) => b[1] - a[1])) {
  if (count < 25) continue
  if (documentedImportant.has(rel)) continue
  issues.push({
    rule: 'important-density',
    severity: 'P2',
    file: rel,
    message: `${count} 处 !important 且文件未声明原因：补一条 important-rationale 注释说明为何压不过，或改提升特异性`,
  })
}

for (const [rel, count] of [...colorPerFile].sort((a, b) => b[1] - a[1]).slice(0, 10)) {
  if (count < 100) continue
  if (acknowledgedColorDebt.has(rel)) continue
  issues.push({
    rule: 'color-token-debt',
    severity: 'P2',
    file: rel,
    message: `合计 ${count} 处裸色值，属令牌化的高优先文件`,
  })
}

/**
 * 找出「默认不可见、只有 :hover 才可见」的选择器，并确认它有没有
 * `:focus-visible` / `:focus-within` 等价分支 —— 没有的话键盘用户永远看不到。
 */
function collectHoverOnlyReveals(rel, css, lineBase) {
  const rules = splitCssRules(css, lineBase)
  /** @type {Map<string, { hidden: boolean, hover: boolean, focus: boolean, line: number }>} */
  const byBase = new Map()

  for (const rule of rules) {
    const hiddenByOpacity = /(?:^|[;\s])opacity\s*:\s*0(?:\s|;|$)/.test(rule.body)
    const hiddenByVisibility = /(?:^|[;\s])visibility\s*:\s*hidden/.test(rule.body)
    if (!hiddenByOpacity && !hiddenByVisibility) continue
    // 只关心会承载交互的元素组：带 :hover 变体的选择器基座
    for (const single of rule.selector.split(',')) {
      const base = single.trim().replace(/::?[a-z-]+(\([^)]*\))?$/i, '')
      if (!base) continue
      const entry = byBase.get(base) ?? { hidden: false, hover: false, focus: false, line: rule.line }
      entry.hidden = true
      byBase.set(base, entry)
    }
  }
  if (!byBase.size) return

  for (const rule of rules) {
    for (const single of rule.selector.split(',')) {
      const selector = single.trim()
      const isHover = /:hover/.test(selector)
      const isFocus = /:focus-visible|:focus-within|:focus\b/.test(selector)
      if (!isHover && !isFocus) continue
      const base = selector.replace(/:hover|:focus-visible|:focus-within|:focus\b/g, '').trim()
      const entry = byBase.get(base)
      if (!entry) continue
      if (isHover) entry.hover = true
      if (isFocus) entry.focus = true
    }
  }

  for (const [base, entry] of byBase) {
    if (!entry.hidden || !entry.hover || entry.focus) continue
    // 只对「模板里挂在可聚焦元素上」的类名提要求：纯展示的卡片（KPI 数字、列表文章）
    // 本来就没有键盘路径，给它补 :focus-visible 是一个永远不生效的分支，
    // 反而会让这条检查通过 —— 那种「修好了但其实没修」的假绿必须有规则挡着。
    const className = /^\.([\w-]+)/.exec(base.trim())?.[1]
    if (!className || isFocusNeverMatched(className)) continue
    issues.push({
      rule: 'hover-only-reveal',
      severity: 'P2',
      file: rel,
      line: entry.line,
      message: `${base} 仅 :hover 显现，缺 :focus-visible / :focus-within 分支（键盘不可见）`,
    })
  }
}

/**
 * 找出同文件内「内容高度重合但不一致」的 at-rule 块。
 *
 * 判定：把每个 at-rule 堆栈内的声明行当作集合，两集合 Jaccard ≥ 0.7 且不相等即报。
 * 只有参与比对的两块都不少于 12 行时才判定 —— 短块偶然重合太多，报出来是噪音。
 */
function collectTwinBlockDrift(rel, css, lineBase) {
  /** @type {Map<string, { lines: Set<string>, line: number }>} */
  const groups = new Map()
  for (const rule of splitCssRules(css, lineBase)) {
    const key = rule.atRules.join(' && ') || '(top level)'
    const entry = groups.get(key) ?? { lines: new Set(), line: rule.line }
    // 必须把选择器一起拼进去：只比声明集合会把「.a{color:red}」与「.b{color:red}」
    // 判成相同，而这两条在页面上作用的对象完全不同。
    const decls = rule.body
      .split(';')
      .map((raw) => raw.replace(/\s+/g, ' ').trim())
      .filter((decl) => decl.length > 3)
      .join('; ')
    if (decls) entry.lines.add(`${rule.selector} { ${decls} }`)
    groups.set(key, entry)
  }
  const entries = [...groups].filter(([, entry]) => entry.lines.size >= 12)
  for (let i = 0; i < entries.length; i += 1) {
    for (let j = i + 1; j < entries.length; j += 1) {
      const [keyA, a] = entries[i]
      const [keyB, b] = entries[j]
      const shared = [...a.lines].filter((decl) => b.lines.has(decl)).length
      const union = a.lines.size + b.lines.size - shared
      if (union === 0) continue
      const similarity = shared / union
      if (similarity < 0.7) continue
      const onlyA = [...a.lines].filter((decl) => !b.lines.has(decl))
      const onlyB = [...b.lines].filter((decl) => !a.lines.has(decl))
      if (!onlyA.length && !onlyB.length) continue // 完全一致：是刻意的双份，不报
      issues.push({
        rule: 'twin-block-drift',
        severity: 'P2',
        file: rel,
        line: b.line,
        message:
          `\`${keyA}\` 与 \`${keyB}\` 有 ${Math.round(similarity * 100)}% 声明相同但已漂移：` +
          `A 独有 ${onlyA.length} 条（如 ${onlyA[0]?.slice(0, 40) ?? ''}），B 独有 ${onlyB.length} 条（如 ${onlyB[0]?.slice(0, 40) ?? ''}）`,
      })
    }
  }
}

/**
 * 去掉 `var(...)` 调用内部的内容，只留调用之外的文本。
 *
 * 用途：统计「裸色值」时排除 `var(--x, #fallback)` 里的兜底值。
 * 嵌套 var 靠括号计数处理（`var(--a, var(--b, #fff))` 要整段跳过）。
 */
function stripVarFallbacks(css) {
  let out = ''
  let i = 0
  while (i < css.length) {
    const start = css.indexOf('var(', i)
    if (start === -1) {
      out += css.slice(i)
      break
    }
    out += css.slice(i, start)
    let depth = 0
    let j = start
    while (j < css.length) {
      if (css[j] === '(') depth += 1
      else if (css[j] === ')') {
        depth -= 1
        if (depth === 0) break
      }
      j += 1
    }
    i = j + 1
  }
  return out
}

/** `@keyframes` 的步骤选择器（`from` / `to` / `50%` 等）。 */
function isKeyframeStep(selector, atRules) {
  if (!atRules.some((name) => name.startsWith('@keyframes'))) return false
  return /^(from|to|\d+(\.\d+)?%)(\s*,\s*(from|to|\d+(\.\d+)?%))*$/.test(selector.trim())
}

function normalizeBody(body) {
  return body
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

const code = finish(
  'style-audit',
  issues,
  {
    scannedFiles: files.length,
    styleSegments: segments.length,
    definedVars: definedVars.size,
    importantTotal: [...importantPerFile.values()].reduce((a, b) => a + b, 0),
    hardcodedColorTotal: [...colorPerFile.values()].reduce((a, b) => a + b, 0),
    acknowledgedColorDebt: [...acknowledgedColorDebt]
      .map(([rel, info]) => `${rel}（hex ${info.hex} / 色值 ${info.total}）：${info.reason}`)
      .join(' | '),
  },
  { failOn: ['P0', 'P1'] },
)
process.exit(code)
