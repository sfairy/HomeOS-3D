#!/usr/bin/env node
/** 性能审计：找「不会让任何测试失败、但会让用户多下载 / 多绘制」的结构问题。 */
import { readFileSync, statSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import {
  ROOT,
  collectAuditFiles,
  finish,
  isGeneratedSceneCopy,
  parseVueStyles,
  parseVueTemplate,
  scanTags,
  splitCssRules,
  stripCssComments,
  walk,
} from './audit-lib.mjs'

/** @type {import('./audit-lib.mjs').Issue[]} */
const issues = []

const files = collectAuditFiles()

// 1) 同一份 CSS 被多个文件引用（跨 chunk 重复的根因）
/** @type {Map<string, Set<string>>} css 绝对路径 → 引用它的文件 */
const cssImporters = new Map()
for (const entry of files) {
  if (!/\.(vue|ts|css)$/.test(entry.rel)) continue
  if (!entry.rel.startsWith('homeos/frontend/src') && !entry.rel.startsWith('homeos-store/frontend/src')) continue
  const source = readFileSync(entry.file, 'utf8')
  for (const match of source.matchAll(/@import\s+(?:url\()?['"]([^'"]+\.css)['"]/g)) {
    const specifier = match[1]
    const resolved = resolveCssSpecifier(entry.file, specifier)
    if (!resolved) continue
    const bucket = cssImporters.get(resolved) ?? new Set()
    bucket.add(entry.rel)
    cssImporters.set(resolved, bucket)
  }
}
// 只报「被两个以上**路由组件**各自引用」的：那才是构建后分处两个异步 chunk、各下载一次的复制。同一个功能目录里的若干弹窗互相引用同一份基础样式属正常（它们本来就落在同一个 chunk 里），报出来只会淹没真正的信号。
const ROUTE_COMPONENT = /(Page|View)\.vue$|\/entries\/[^/]+\.vue$/
for (const [cssFile, importers] of [...cssImporters].sort((a, b) => b[1].size - a[1].size)) {
  const routeImporters = [...importers].filter((rel) => ROUTE_COMPONENT.test(rel))
  if (routeImporters.length < 2) continue
  let size = 0
  try {
    size = statSync(cssFile).size
  } catch {
    size = 0
  }
  issues.push({
    rule: 'css-import-multi-importer',
    severity: 'P1',
    file: relative(ROOT, cssFile),
    message: `被 ${routeImporters.length} 个路由组件各自 @import（约 ${Math.round(size / 1024)} KB）：${routeImporters.sort().join('、')}。构建后会在每个路由的 chunk 里各存一份`,
  })
}

// ── 2) index.html 全站加载的「路由私有」样式 ── 判定要求两条同时成立：a.
const classUsage = collectClassUsage(files)
for (const htmlPath of ['homeos-store/frontend/index.html', 'homeos/frontend/index.html']) {
  const absolute = join(ROOT, htmlPath)
  let html
  try {
    html = readFileSync(absolute, 'utf8')
  } catch {
    continue
  }
  const seenHref = new Set()
  for (const match of html.matchAll(/<link[^>]*href="([^"]+\.css)"[^>]*>/g)) {
    const href = match[1]
    // 同一张表会在 defer 清单与 noscript 里各出现一次，只判一次
    if (seenHref.has(href)) continue
    seenHref.add(href)
    const cssFile = resolvePublicHref(htmlPath, href)
    if (!cssFile) continue
    const analysis = analyzePrefixConcentration(cssFile)
    if (!analysis) continue
    if (analysis.share < 0.75 || analysis.classCount < 20) continue
    const owners = classUsage.filesForPrefix(analysis.prefix, htmlPath.startsWith('homeos-store') ? 'store' : 'homeos')
    if (!owners || owners.size === 0) continue
    const featureDirs = new Set([...owners].map(featureDirOf).filter(Boolean))
    if (featureDirs.size !== 1) continue
    issues.push({
      rule: 'index-html-route-private-css',
      severity: 'P1',
      file: htmlPath,
      message: `${href} 在 index.html 无条件加载，但 ${Math.round(analysis.share * 100)}% 的选择器属 \`${analysis.prefix}\` 命名空间，且只有 \`${[...featureDirs][0]}\` 使用（${Math.round(analysis.size / 1024)} KB 每页都付）`,
    })
  }
}

// 3) 性能分档够不到 body 级浮层
const allCssText = files
  .filter((entry) => entry.rel.endsWith('.css'))
  .map((entry) => readFileSync(entry.file, 'utf8'))
  .join('\n')
const perfTierMirroredToHtml = /html\[data-perf/.test(allCssText)

for (const entry of files) {
  if (!entry.rel.endsWith('.vue')) continue
  const template = parseVueTemplate(entry.file)
  if (!template) continue
  if (!/Teleport\s+to="body"/.test(template.content)) continue
  const tags = scanTags(template.content, template.lineBase)
  const rootClass = tags
    .slice(1)
    .map((tag) => firstClass(tag.attrs))
    .find((value) => Boolean(value))
  if (perfTierMirroredToHtml) continue
  // Teleport 是模板第一个节点 = 整页级浮层（屏保 / 地震 / 引导），降级缺失影响最大；嵌在组件内部的 teleport（工具条一类）同样在分档之外，但影响小一档。
  const teleportIsRoot = tags[0]?.name === 'Teleport'
  issues.push({
    rule: 'body-teleport-outside-perf-tier',
    severity: teleportIsRoot ? 'P1' : 'P2',
    file: entry.rel,
    message: `Teleport 到 body${rootClass ? `（根类 .${rootClass}）` : ''}：性能分档只挂在 .app-shell 上，perf-low 的降级对它无效`,
  })
}

// ── 清单：deep: true 侦听 ── 必须先去注释再匹配：`// 原写法 deep: true 会…` 这种「说明为什么不用 deep」的注释会被当成真的用了 deep，报出来就是纯噪音（`use-floating-hub.ts` 就是实例）。
const tsBlockComment = /\/\*[\s\S]*?\*\//g
const tsLineComment = /(^|\n)[ \t]*\/\/[^\n]*/g

/** 已核验的 deep: true 侦听（必须说明为什么不会在每帧/每次轮询里遍历整棵树）。键是仓库相对路径，值是期望命中次数 + 证据，改了写法或新增第二处时会重新报出来。 */
const DEEP_WATCH_VERIFIED = new Map([
  [
    'homeos/frontend/src/domain/layout/pending.ts',
    {
      count: 1,
      reason: '编辑变更 200ms 防抖（scheduleRecompute）后才整树 diff，作用域销毁时清定时器',
    },
  ],
  [
    'homeos/frontend/src/domain/layout/store/create-layout-dirty-tracking.ts',
    {
      count: 1,
      reason: '首次脏变更后立即 disarm() 卸载深侦听，仅在保存/加载复位重新挂载',
    },
  ],
])
const verifiedDeepWatch = []
for (const entry of files) {
  if (!/\.(vue|ts)$/.test(entry.rel)) continue
  const source = readFileSync(entry.file, 'utf8').replace(tsBlockComment, '').replace(tsLineComment, '$1')
  const count = (source.match(/deep\s*:\s*true/g) ?? []).length
  if (!count) continue
  const verified = DEEP_WATCH_VERIFIED.get(entry.rel)
  if (verified && verified.count === count) {
    verifiedDeepWatch.push(`\`${entry.rel}\`：${verified.reason}`)
    continue
  }
  issues.push({
    rule: 'deep-watch',
    severity: 'P2',
    file: entry.rel,
    message: `${count} 处 deep: true 侦听：确认是否每帧/每次轮询都会触发（切换为浅比较或 shallowRef 可省遍历）`,
  })
}

// 清单：ECharts 整份替换（`setOption(option, true)`）
const sourceFiles = files.filter((entry) => /\.(vue|ts)$/.test(entry.rel))
for (const entry of sourceFiles) {
  const source = readFileSync(entry.file, 'utf8')
  const count = (source.match(/\.setOption\([^)]*,\s*true\s*\)/g) ?? []).length
  if (!count) continue
  issues.push({
    rule: 'chart-notmerge-setoption',
    severity: 'P2',
    file: entry.rel,
    message: `${count} 处 setOption(..., true)：每次刷新重建整图并重播入场动画，改用 { notMerge: false, replaceMerge: ['series'] }（见 MERGE_CHART_OPTION）`,
  })
}

// 清单：定时器与 rAF 配对
let setIntervalCount = 0
let clearIntervalCount = 0
let rafCount = 0
let cancelRafCount = 0
for (const entry of sourceFiles) {
  const source = readFileSync(entry.file, 'utf8')
  setIntervalCount += (source.match(/setInterval\(/g) ?? []).length
  clearIntervalCount += (source.match(/clearInterval\(/g) ?? []).length
  rafCount += (source.match(/requestAnimationFrame\(/g) ?? []).length
  cancelRafCount += (source.match(/cancelAnimationFrame\(/g) ?? []).length
}

// 清单：CSS 关键帧里的高开销属性 + 常驻 will-change（把 GPU 合成与滤镜成本挡在门外）
const VERIFIED_FILTER_KEYFRAMES = new Map([
  ['display-boot-lit', '一次性启动点亮，0.25s forwards'],
  ['afh-in', '悬浮坞一次性入场，0.6s forwards'],
  ['clockGlow', '时钟文字静态层的小面积 text-shadow 呼吸（单实例）'],
  ['charge-battery-pulse-low', '低电量填充条单元素亮度呼吸'],
  ['hb-camera-device-lens-breathe', '摄像头镜头 6px 指示灯呼吸'],
  ['hb-cover-panel-shift', '窗帘面板单元素亮度呼吸'],
  ['hb-cover-slat-shimmer', '窗帘叶片亮度 shimmer'],
  ['hb-climate-running-glow', '空调运行单元素 drop-shadow 小面积呼吸'],
  ['hb-vacuum-arrive', '扫地机一次性入场'],
  ['hb-switch-arrive', '开关一次性入场'],
  ['hb-climate-unit-drop', '温控单位一次性入场'],
  ['hb-line-chart-current-pulse', '折线图当前值小圆点呼吸'],
  ['hb-media-speaker-breathe', '媒体音箱小面积呼吸'],
  ['hb-air-purifier-body-glow', '净化器机身小面积亮度呼吸'],
  ['hb-presence-walk-bob', '人体存在走动一次性/低频动画'],
  ['i3d-device-vent-glow', '出风口状态指示亮度呼吸'],
  ['i3d-device-cover-slat-shimmer', '窗帘叶片状态指示亮度 shimmer'],
  ['i3d-device-airer-rack-nudge', '晾衣杆状态指示亮度呼吸'],
  ['i3d-device-tv-pulse', '电视屏状态指示亮度呼吸'],
  ['i3d-device-nas-bay', 'NAS 盘位状态指示亮度呼吸'],
])

const VERIFIED_PERSISTENT_WILL_CHANGE = [
  /\.is-transitioning\b/,
  /\.is-navigation-dragging\b/,
  /\.has-marker-motion\b/,
  /\.app-shell--resizing\b/,
  /\.route-fade-(?:enter|leave)-active\b/,
  /\.settings-orch-drag-ghost\b/,
  /\.hb-presence-sensor\.is-occupied\b/,
  /\.hos-scene__hex::before\b/,
]

const cssSegments = []
for (const entry of files) {
  if (entry.rel.endsWith('.css')) {
    // 生成的两份 scene 副本内容一致，跳过避免重复报；下面补扫真源一份。
    if (isGeneratedSceneCopy(entry.rel)) continue
    cssSegments.push({
      file: entry.rel,
      css: readFileSync(entry.file, 'utf8'),
      lineBase: 1,
    })
  } else if (entry.rel.endsWith('.vue')) {
    for (const style of parseVueStyles(entry.file)) {
      cssSegments.push({
        file: entry.rel,
        css: style.content,
        lineBase: style.lineBase,
      })
    }
  }
}
const sharedSceneCss = join(ROOT, 'packages/shared/scene/static/scene.css')
if (exists(sharedSceneCss)) {
  cssSegments.push({
    file: 'packages/shared/scene/static/scene.css',
    css: readFileSync(sharedSceneCss, 'utf8'),
    lineBase: 1,
  })
}

for (const segment of cssSegments) {
  const css = maskCssComments(segment.css)
  // 同一选择器同时声明 filter/backdrop-filter 与 animation：滤镜层会在动画期间逐帧重光栅化。
  const filterSelectors = new Map()
  const animatedSelectors = new Map()
  for (const rule of splitCssRules(css, segment.lineBase)) {
    if (rule.atRules.some((name) => /@(?:-webkit-)?keyframes/.test(name))) continue
    const selectors = splitSelectorList(rule.selector)
    if (!selectors.length) continue
    const filterMatch = /(?:^|[;\s{])(?:-webkit-)?(?:backdrop-)?filter\s*:\s*([^;}]+)/.exec(rule.body)
    if (filterMatch && !/^\s*none\b/i.test(filterMatch[1])) {
      for (const selector of selectors) if (!filterSelectors.has(selector)) filterSelectors.set(selector, rule.line)
    }
    for (const animationMatch of rule.body.matchAll(/(?:^|[;\s{])animation\s*:\s*([^;}]+)/g)) {
      const value = animationMatch[1].trim()
      if (!/\binfinite\b/i.test(value)) continue
      for (const selector of selectors) if (!animatedSelectors.has(selector)) animatedSelectors.set(selector, rule.line)
    }
  }
  for (const [selector, filterLine] of filterSelectors) {
    const animationLine = animatedSelectors.get(selector)
    if (animationLine === undefined) continue
    issues.push({
      rule: 'animated-filter-layer',
      severity: 'P1',
      file: segment.file,
      line: filterLine,
      message: `${selector} 同时带 filter/backdrop-filter（第 ${animationLine} 行无限 animation）：把模糊下沉到静态子/伪元素或改用合成属性`,
    })
  }

  for (const block of collectKeyframeBlocks(css)) {
    const line = segment.lineBase + countNewlines(css, block.start)
    if (/(?:^|[;\s{])(?:-webkit-)?(?:backdrop-)?filter\s*:/.test(block.body)) {
      const verified = VERIFIED_FILTER_KEYFRAMES.get(block.name)
      if (!verified) {
        issues.push({
          rule: 'keyframe-expensive-filter',
          severity: 'P1',
          file: segment.file,
          line,
          message: `@keyframes ${block.name} 逐帧动画 filter/backdrop-filter；改用 opacity/transform 合成动画，若确为一次性小面积动效请登记 VERIFIED_FILTER_KEYFRAMES`,
        })
      }
    }
    const shadowBlur = maxKeyframeShadowBlur(block.body)
    if (shadowBlur >= 20) {
      issues.push({
        rule: 'keyframe-large-shadow',
        severity: 'P1',
        file: segment.file,
        line,
        message: `@keyframes ${block.name} 逐帧重绘 box-shadow（blur=${shadowBlur}px）；把阴影放到静态层或伪元素上只动画 opacity/scale`,
      })
    }
  }

  for (const match of css.matchAll(/(?:^|[;{])\s*will-change\s*:\s*([^;}]+)/g)) {
    const values = match[1]
      .split(',')
      .map((value) => value.replace(/!important/gi, '').trim())
      .filter(Boolean)
    if (!values.length || values.every((value) => /^(auto|none|initial|unset|revert)$/i.test(value))) continue
    const selector = enclosingRuleSelector(css, match.index + match[0].indexOf('will-change'))
    if (VERIFIED_PERSISTENT_WILL_CHANGE.some((pattern) => pattern.test(selector))) continue
    const line = segment.lineBase + countNewlines(css, match.index + match[0].indexOf('will-change'))
    issues.push({
      rule: 'persistent-will-change',
      severity: 'P1',
      file: segment.file,
      line,
      message: `常驻 will-change: ${values.join(', ')}（${selector || '未知选择器'}）；仅允许手势/过渡激活态，或登记白名单并说明理由`,
    })
  }
}

// 清单：静态资源体积快照（进 meta，供前后对比）
const assetSizes = {}
for (const dir of ['homeos/frontend/public/static/vendor', 'homeos-store/frontend/public/static']) {
  assetSizes[dir] = directorySize(join(ROOT, dir))
}

const code = finish(
  'perf-audit',
  issues,
  {
    scannedFiles: files.length,
    setInterval: setIntervalCount,
    clearInterval: clearIntervalCount,
    requestAnimationFrame: rafCount,
    cancelAnimationFrame: cancelRafCount,
    perfTierMirroredToHtml,
    deepWatchVerified: verifiedDeepWatch,
    ...assetSizes,
  },
  { failOn: ['P0', 'P1'] },
)
process.exit(code)

// 辅助

/** 把规则的选择器列表按顶层逗号拆开（不拆 `:is(a, b)` 等括号内的逗号）。 */
function splitSelectorList(selector) {
  const out = []
  let depth = 0
  let start = 0
  for (let index = 0; index < selector.length; index += 1) {
    const ch = selector[index]
    if (ch === '(' || ch === '[') depth += 1
    else if (ch === ')' || ch === ']') depth = Math.max(0, depth - 1)
    else if (ch === ',' && depth === 0) {
      const part = selector.slice(start, index).replace(/\s+/g, ' ').trim()
      if (part) out.push(part)
      start = index + 1
    }
  }
  const tail = selector.slice(start).replace(/\s+/g, ' ').trim()
  if (tail) out.push(tail)
  return out
}

/** 把 `@import './x.css'` 解析成绝对路径；`@/` 前缀按两套前端的 `src` 别名解析。 */
function resolveCssSpecifier(fromFile, specifier) {
  const base = dirname(fromFile)
  if (specifier.startsWith('@/')) {
    const rel = specifier.slice(2)
    const candidates = [
      join(ROOT, 'homeos/frontend/src', rel),
      join(ROOT, 'homeos-store/frontend/src', rel),
      join(ROOT, 'packages/shared/src', rel),
    ]
    return candidates.find((candidate) => exists(candidate)) ?? null
  }
  if (specifier.startsWith('.')) {
    const resolved = resolve(base, specifier)
    return exists(resolved) ? resolved : null
  }
  return null
}

/** 把 index.html 里的 `/store-static/x.css` / `/static/x.css` 解析回仓库里的源文件。 */
function resolvePublicHref(htmlPath, href) {
  const candidates = []
  if (href.startsWith('/store-static/')) {
    candidates.push(join(ROOT, 'homeos-store/frontend/public/static', href.slice('/store-static/'.length)))
  } else if (href.startsWith('/static/')) {
    candidates.push(join(ROOT, 'homeos/frontend/public/static', href.slice('/static/'.length)))
    candidates.push(join(ROOT, 'homeos-store/frontend/public/static', href.slice('/static/'.length)))
  } else if (href.startsWith('/src/')) {
    candidates.push(join(ROOT, 'homeos-store/frontend', href.slice(1)))
    candidates.push(join(ROOT, 'homeos/frontend', href.slice(1)))
  }
  return candidates.find((candidate) => exists(candidate)) ?? null
}

/** 统计一个 CSS 文件的「命名空间集中度」：多数选择器是否共用一个前缀。 */
function analyzePrefixConcentration(cssFile) {
  let css
  try {
    css = readFileSync(cssFile, 'utf8')
  } catch {
    return null
  }
  const plain = stripCssComments(css)
  const classes = new Set()
  for (const rule of splitCssRules(plain)) {
    for (const match of rule.selector.matchAll(/\.([a-zA-Z][\w-]*)/g)) classes.add(match[1])
  }
  if (classes.size < 20) return null
  /** @type {Map<string, number>} */
  const byPrefix = new Map()
  for (const name of classes) {
    const prefix = name.includes('-') ? `${name.split('-')[0]}-` : name
    byPrefix.set(prefix, (byPrefix.get(prefix) ?? 0) + 1)
  }
  const [prefix, count] = [...byPrefix].sort((a, b) => b[1] - a[1])[0]
  let size = 0
  try {
    size = statSync(cssFile).size
  } catch {
    size = 0
  }
  return { prefix, share: count / classes.size, classCount: classes.size, size }
}

function firstClass(attrs) {
  const match = /(?:^|\s)class\s*=\s*"([^"]*)"/.exec(attrs)
  if (!match) return null
  const token = match[1].split(/\s+/).find((item) => item && !item.includes('{'))
  return token ?? null
}

/**
 * 收集「哪个 .vue 用了哪个类名前缀」，用于判断一张表是否只服务一个路由。按 **前端** 分开统计：`hm-` 在两个前端里指向不同功能（主应用是 home-mode 编辑器，商店是首页营销区），混在一起算会让两边都永远判不出「路由私有」。
 * @returns {{ filesForPrefix: (prefix: string, root: string) => Set<string> | null }}
 */
function collectClassUsage(entries) {
  /** @type {Map<string, Map<string, Set<string>>>} root → 前缀 → 文件 */
  const byRoot = new Map()
  for (const entry of entries) {
    if (!entry.rel.endsWith('.vue')) continue
    const template = parseVueTemplate(entry.file)
    if (!template) continue
    const prefixMap = byRoot.get(entry.root) ?? new Map()
    for (const match of template.content.matchAll(/class="([^"]*)"/g)) {
      for (const token of match[1].split(/\s+/)) {
        if (!token || /[{}]/.test(token)) continue
        const prefix = token.includes('-') ? `${token.split('-')[0]}-` : token
        const bucket = prefixMap.get(prefix) ?? new Set()
        bucket.add(entry.rel)
        prefixMap.set(prefix, bucket)
      }
    }
    byRoot.set(entry.root, prefixMap)
  }
  return {
    filesForPrefix: (prefix, root) => byRoot.get(root)?.get(prefix) ?? null,
  }
}

/** 取 `features/<x>/` 这一级；不在 features 下返回 null。 */
function featureDirOf(rel) {
  const match = /\/features\/([^/]+)\//.exec(rel)
  return match ? `features/${match[1]}` : null
}

function exists(path) {
  return statSync(path, { throwIfNoEntry: false })?.isFile() ?? false
}

function directorySize(dir) {
  let total = 0
  for (const file of walk(dir, ['.css', '.js', '.woff2', '.svg', '.glb'])) {
    try {
      total += statSync(file).size
    } catch {
      /* 并发删除：忽略 */
    }
  }
  return `${Math.round(total / 1024)}KB`
}

/** 去掉注释但保留换行，确保后续行号与原文件一致。 */
function maskCssComments(css) {
  return css.replace(/\/\*[\s\S]*?\*\//g, (match) => match.replace(/[^\n]/g, ' '))
}

function countNewlines(text, endIndex) {
  let count = 0
  for (let i = 0; i < endIndex && i < text.length; i++) if (text.charCodeAt(i) === 10) count++
  return count
}

/** 从 `{` 开始按花括号配对找块尾，跳过字符串字面量里的括号。 */
function findBlockEnd(css, openIndex) {
  let depth = 0
  let index = openIndex
  while (index < css.length) {
    const ch = css[index]
    if (ch === '"' || ch === "'") {
      const quote = ch
      index++
      while (index < css.length) {
        if (css[index] === '\\') {
          index += 2
          continue
        }
        if (css[index] === quote) {
          index++
          break
        }
        index++
      }
      continue
    }
    if (ch === '{') depth++
    else if (ch === '}') {
      depth--
      if (depth === 0) return index
    }
    index++
  }
  return -1
}

/** 扫描所有 `@keyframes` 块（注释已遮罩，行号不漂移）。 */
function collectKeyframeBlocks(css) {
  const blocks = []
  for (const match of css.matchAll(/@(?:-webkit-)?keyframes\s+([\w-]+)\s*\{/g)) {
    const openIndex = match.index + match[0].length - 1
    const endIndex = findBlockEnd(css, openIndex)
    if (endIndex < 0) continue
    blocks.push({
      name: match[1],
      start: match.index,
      body: css.slice(openIndex + 1, endIndex),
    })
  }
  return blocks
}

/** 提取关键帧体内 box-shadow 的最大 blur 半径（px）。 */
function maxKeyframeShadowBlur(body) {
  let maxBlur = 0
  for (const match of body.matchAll(/box-shadow\s*:([^;}]+)/g)) {
    for (const group of match[1].split(/,(?![^(]*\))/)) {
      const clean = group
        .replace(/rgba?\([^)]*\)/gi, ' ')
        .replace(/#[0-9a-f]{3,8}/gi, ' ')
        .replace(/color-mix\([^)]*\)/gi, ' ')
        .replace(/var\([^)]*\)/gi, ' ')
        .replace(/\b(inset|none)\b/gi, ' ')
      const numbers = [...clean.matchAll(/-?\d*\.?\d+(?:px)?/g)].map((token) => parseFloat(token[0]))
      if (numbers.length >= 3) maxBlur = Math.max(maxBlur, Math.abs(numbers[2]))
    }
  }
  return Math.round(maxBlur)
}

/** 取声明所在规则块的选择器（向后找未配对的 `{`）。 */
function enclosingRuleSelector(css, declarationIndex) {
  let depth = 0
  let openIndex = -1
  for (let i = declarationIndex - 1; i >= 0; i--) {
    const ch = css[i]
    if (ch === '}') depth++
    else if (ch === '{') {
      if (depth === 0) {
        openIndex = i
        break
      }
      depth--
    }
  }
  if (openIndex < 0) return ''
  let start = openIndex - 1
  while (start >= 0 && !'{};'.includes(css[start])) start--
  return css
    .slice(start + 1, openIndex)
    .replace(/\s+/g, ' ')
    .trim()
}
